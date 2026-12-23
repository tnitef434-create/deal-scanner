import * as cheerio from 'cheerio';
import { config } from '../config.ts';
import { memo } from '../core/db.ts';
import { get, getJson } from '../core/http.ts';

export interface Hit { title: string; url: string; snippet: string }
export class SearchPaused extends Error {}

const text = (html = '') => cheerio.load(html).text().replace(/\s+/g, ' ').trim();

async function brave(query: string, country: string, signal?: AbortSignal): Promise<Hit[]> {
  const url = `https://api.search.brave.com/res/v1/web/search?count=15&country=${country}&q=${encodeURIComponent(query)}`;
  const data = await getJson(url, { signal, headers: { accept: 'application/json', 'x-subscription-token': config.braveKey } });
  return (data.web?.results ?? []).map((r: any) => ({ title: text(r.title), url: r.url, snippet: text([r.description, ...(r.extra_snippets ?? [])].join(' ')) }));
}

export function parseDuckDuckGo(html: string): Hit[] {
  const $ = cheerio.load(html);
  return $('.result').not('.result--ad').toArray().flatMap((el) => {
    const link = $(el).find('a.result__a');
    const href = link.attr('href');
    if (!href) return [];
    const outer = new URL(href, 'https://duckduckgo.com');
    const url = outer.searchParams.get('uddg') ?? outer.href;
    return /^https?:/.test(url) && !/duckduckgo\.com\/y\.js/.test(url)
      ? [{ title: link.text().trim(), url, snippet: $(el).find('.result__snippet').text().replace(/\s+/g, ' ').trim() }] : [];
  });
}

/** When DuckDuckGo asks for a human, it gets left alone for half an hour. */
let pausedUntil = 0;
const PAUSED = 'The free search has paused us, so fewer pages were searched. It recovers by itself; a Brave Search key avoids it (see the README).';

async function duckDuckGo(query: string, country: string, signal?: AbortSignal): Promise<Hit[]> {
  if (Date.now() < pausedUntil) throw new SearchPaused(PAUSED);
  const region = { GB: 'uk-en', US: 'us-en', NL: 'nl-nl', DE: 'de-de', FR: 'fr-fr', ES: 'es-es', IT: 'it-it', PL: 'pl-pl', BE: 'be-nl', TR: 'tr-tr', BR: 'br-pt', SE: 'se-sv' }[country] ?? 'wt-wt';
  const page = await get(`https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}&kl=${region}`, { signal });
  const hits = parseDuckDuckGo(page.text);
  if (!hits.length && (page.status !== 200 || page.blocked || /anomaly|challenge/i.test(page.text))) {
    pausedUntil = Date.now() + 30 * 60_000;
    throw new SearchPaused(PAUSED);
  }
  return hits;
}

export const search = async (query: string, country: string, signal?: AbortSignal, allowed = true): Promise<Hit[]> => {
  if (!config.search || !allowed) throw new SearchPaused('Only coupon pages with a fixed address were checked, not the whole web.');
  return memo(`search:${config.braveKey ? 'b' : 'd'}:${country}:${query}`, 12, () => (config.braveKey ? brave : duckDuckGo)(query, country, signal));
};
