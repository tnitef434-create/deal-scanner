import * as cheerio from 'cheerio';
import { memo } from '../core/db.ts';
import { get } from '../core/http.ts';

const FREE = /\b(free|gratis|kostenlos|gratuit|gratuite|darmowy|za darmo|freebie|0[.,]00)\b/i;
/** "1+1 gratis" and "free with" are discounts, and so is anything with a price. */
export const isFree = (title: string, price: string) =>
  !/[1-9]/.test(price) && !/\d\s?\+\s?\d/.test(title) && FREE.test(title.replace(/free (?:s&h|shipping|delivery|postage|c&c|click|with)|gratis (?:verzending|bij|przy)/gi, ''));

/** Deal communities that publish an RSS feed for exactly this purpose. */
export const FEEDS = [
  { id: 'nl', country: 'NL', name: 'Pepper', url: 'https://nl.pepper.com/rss/nieuw' },
  { id: 'gb', country: 'GB', name: 'HotUKDeals', url: 'https://www.hotukdeals.com/rss/new' },
  { id: 'de', country: 'DE', name: 'mydealz', url: 'https://www.mydealz.de/rss/alles' },
  { id: 'fr', country: 'FR', name: 'Dealabs', url: 'https://www.dealabs.com/rss/tous' },
  { id: 'pl', country: 'PL', name: 'Pepper Poland', url: 'https://www.pepper.pl/rss/wszystkie' },
  { id: 'us', country: 'US', name: 'DealNews', url: 'https://www.dealnews.com/?rss=1' },
  { id: 'au', country: 'AU', name: 'OzBargain', url: 'https://www.ozbargain.com.au/deals/feed' },
];

export interface FeedDeal { title: string; url: string; price: string; shop: string; country: string; source: string; at: number; free: boolean }

export function parseFeed(xml: string, feed: { country: string; name: string }): FeedDeal[] {
  const $ = cheerio.load(xml, { xml: true });
  return $('item').toArray().map((el) => {
    const item = $(el), merchant = item.children('pepper\\:merchant');
    const title = item.children('title').text().trim();
    const price = merchant.attr('price') ?? /[$€£]\s?\d[\d.,]*/.exec(title)?.[0] ?? '';
    return {
      title, price, shop: merchant.attr('name') ?? /@ (.+)$/.exec(title)?.[1] ?? '', url: item.children('link').text().trim(),
      country: feed.country, source: feed.name, at: Date.parse(item.children('pubDate').text()) || 0,
      free: isFree(title, price),
    };
  }).filter((d) => d.title && /^https?:/.test(d.url));
}

export async function loadFeeds(): Promise<{ deals: FeedDeal[]; failed: string[] }> {
  const failed: string[] = [];
  const lists = await Promise.all(FEEDS.map((f) => memo(`feed:${f.id}`, 0.25, async () => {
    const page = await get(f.url);
    if (page.status !== 200) throw new Error(String(page.status));
    return parseFeed(page.text, f);
  }).catch(() => { failed.push(f.name); return [] as FeedDeal[]; })));
  return { deals: lists.flat().sort((a, b) => b.at - a.at), failed };
}
