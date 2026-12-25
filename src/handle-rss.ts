import Parser from 'rss-parser';
import dotenv from 'dotenv';
import { JSDOM } from 'jsdom';
import { consola } from 'consola';
import {
  ALL_STATUS,
  RATING_TEXT,
  SeeState,
  ReadState,
  PlayState,
  ListenState,
} from './const';
import {
  ItemCategory,
  ItemStatus,
  type RSSFeedItem,
  type FeedItem,
} from './types';

type ItemInfo = {
  category: ItemCategory;
  id: string;
  status: ItemStatus;
}

dotenv.config();

// Douban intermittently answers GitHub-hosted runners with 403 (anti-bot /
// rate limiting), which used to fail the whole scheduled run and mail a
// failure notice even though the next run 6 hours later succeeded. Send a
// browser-like User-Agent (rss-parser sends none by default), retry
// transient failures with backoff, and if Douban still refuses, warn and
// skip this run instead of exiting 1 -- the RSS items are still there for
// the next scheduled run. Non-transient errors still fail the run.
const TRANSIENT = /Status code (403|408|429|5\d\d)|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|socket hang up|timed out/i;

export async function fetchRSSFeeds(): Promise<RSSFeedItem[]> {
  const DOUBAN_USER_ID = process.env.DOUBAN_USER_ID;
  const parser = new Parser({
    timeout: 15000,
    headers: {
      'User-Agent':
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      Accept: 'application/rss+xml, application/xml;q=0.9, */*;q=0.8',
      'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
    },
  });
  const url = `https://www.douban.com/feed/people/${DOUBAN_USER_ID}/interests`;
  const delays = [0, 5000, 15000, 45000];
  for (let attempt = 0; attempt < delays.length; attempt++) {
    if (delays[attempt]) {
      await new Promise((r) => setTimeout(r, delays[attempt]));
    }
    try {
      const feeds = await parser.parseURL(url);
      return feeds.items;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!TRANSIENT.test(message)) {
        consola.error('Failed to parse RSS url: ', error);
        process.exit(1);
      }
      consola.warn(
        `Douban RSS attempt ${attempt + 1}/${delays.length} failed (${message})`
      );
    }
  }
  // GitHub Actions annotation, visible on the run without failing it.
  console.log(
    '::warning title=Douban RSS unavailable::Transient Douban error after retries; skipping this run, next scheduled run will retry.'
  );
  return [];
}

/**
 * Normalize the given array of RSS feed items.
 *
 * @param {RSSFeedItem[]} feeds - The array of RSS feed items to be normalized.
 * @return {FeedItem[]} The normalized array of feed items.
 */
export function handleRSSFeeds(feeds: RSSFeedItem[]): FeedItem[] {
  const normalizedFeeds: FeedItem[] = [];

  feeds.forEach((item) => {
    const itemInfo = extractItemInfo(item.title!, item.link!);
    if (!itemInfo) {
      return;
    }
    const { category, id, status } = itemInfo;
    const dom = new JSDOM(item.content!.trim());
    const contents = [...dom.window.document.querySelectorAll('td p')];
    const ratingElements = contents.filter((el) => el.textContent!.startsWith('推荐'));
    let ratingNumber = 0;
    if (ratingElements.length) {
      const rating = ratingElements[0].textContent!.replace(/^推荐: /, '').trim();
      ratingNumber = RATING_TEXT[rating as keyof typeof RATING_TEXT];
    }
    const commentElements = contents.filter((el) => el.textContent!.startsWith('备注'));
    let comment = '';
    if (commentElements.length) {
      comment = commentElements[0].textContent!.replace(/^备注: /, '').trim();
    }
    const result = {
      id,
      link: item.link,
      rating: ratingNumber || null,
      comment: typeof comment === 'string' ? comment : null, // 备注：XXX -> 短评
      time: item.isoDate, // '2021-05-30T06:49:34.000Z'
      status,
      category,
    } as FeedItem;
    normalizedFeeds.push(result);
  });

  return normalizedFeeds;
}


/**
 * Extracts the category, ID, and status from the given title and link
 * which are from RSS feed item.
 *
 * @param {string} title - The title to extract the information from.
 * @param {string} link - The link to extract the information from.
 * @return {ItemInfo} An object containing the extracted category, ID, and status.
 */
export function extractItemInfo(title: string, link: string): ItemInfo | undefined {
  const m = title.match(ALL_STATUS)?.[1];

  if (!m) {
    return;
  }

  if (Object.keys(SeeState).includes(m)) {
    const isMovie = link.startsWith('http://movie.douban.com/') || link.startsWith('https://movie.douban.com/');
    return {
      category: isMovie ? ItemCategory.Movie : ItemCategory.Drama,
      id: isMovie
        ? link.match(/movie\.douban\.com\/subject\/(\d+)\/?/)?.[1]!
        : link.match(/www\.douban\.com\/location\/drama\/(\d+)\/?/)?.[1]!,
      status: SeeState[m as keyof typeof SeeState],
    };
  } else if (Object.keys(ReadState).includes(m)) {
    return {
      category: ItemCategory.Book,
      id: link.match(/book\.douban\.com\/subject\/(\d+)\/?/)?.[1]!,
      status: ReadState[m as keyof typeof ReadState],
    };
  } else if (Object.keys(ListenState).includes(m)) {
    return {
      category: ItemCategory.Music,
      id: link.match(/music\.douban\.com\/subject\/(\d+)\/?/)?.[1]!,
      status: ListenState[m as keyof typeof ListenState],
    };
  } else if (Object.keys(PlayState).includes(m)) {
    return {
      category: ItemCategory.Game,
      id: link.match(/www\.douban\.com\/game\/(\d+)\/?/)?.[1]!,
      status: PlayState[m as keyof typeof PlayState],
    };
  }

  return;
}
