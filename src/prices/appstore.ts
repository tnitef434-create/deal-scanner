import { setTimeout as sleep } from 'node:timers/promises';
import * as cheerio from 'cheerio';
import { currencyOf } from '../core/countries.ts';
import { memo } from '../core/db.ts';
import { get, pool } from '../core/http.ts';
import { loadRates, parsePrice } from '../core/money.ts';
import type { PriceSource } from '../core/types.ts';
import { VariantBook, type Listing } from '../core/variants.ts';
import { jsonLd } from './extract.ts';

interface StorePage { found: boolean; listings: Listing[] }

export function readAppStorePage(html: string, country: string): Listing[] {
  const $ = cheerio.load(html);
  const app = jsonLd($).find((n) => n['@type'] === 'SoftwareApplication');
  const offer = Array.isArray(app?.offers) ? app.offers[0] : app?.offers;
  const currency = offer?.priceCurrency ?? currencyOf(country);
  const listings: Listing[] = [];
  if (Number(offer?.price) > 0) listings.push({ name: 'The app itself', amount: Number(offer.price), currency });
  for (const m of html.matchAll(/"leadingText":("(?:[^"\\]|\\.)*"),"trailingText":("(?:[^"\\]|\\.)*")/g)) {
    const money = parsePrice(JSON.parse(m[2]), currency);
    if (money && /\d/.test(m[2])) listings.push({ name: JSON.parse(m[1]), ...money });
  }
  return listings;
}

async function storePage(id: string, country: string, signal: AbortSignal): Promise<StorePage> {
  return memo(`appstore:${id}:${country}`, 12, async () => {
    const page = await get(`https://apps.apple.com/${country.toLowerCase()}/app/id${id}?l=en`, { signal });
    if (page.status === 404) return { found: false, listings: [] };
    if (page.status !== 200) throw new Error(`App Store answered ${page.status}`);
    const inCountry = new URL(page.url).pathname.toLowerCase().startsWith(`/${country.toLowerCase()}/`);
    return { found: inCountry, listings: inCountry ? readAppStorePage(page.text, country) : [] };
  });
}

export const appStore: PriceSource = {
  id: 'appstore',
  name: 'App Store subscriptions',
  buying: 'Your Apple account must be set to that country, and Apple asks for a payment method from there. Switching also moves your other App Store purchases and subscriptions, so many people would need a second account.',
  applies: (t) => Boolean(t.appStoreId),
  async run({ target, home, countries, signal, price, progress }) {
    const id = target.appStoreId!;
    const book = new VariantBook(await loadRates());
    let checked = 0, blocked = 0;
    progress({ total: countries.length });
    const show = (country: string, page: StorePage) => {
      for (const m of book.match(page.listings)) price({
        country, itemKey: 'app:' + m.key, item: m.label, amount: m.amount, currency: m.currency, confidence: m.alsoAt ? 'estimated' : 'exact',
        url: `https://apps.apple.com/${country.toLowerCase()}/app/id${id}`,
        note: m.alsoAt ? `Also listed at ${m.alsoAt} ${m.currency}, so check which one you get` : undefined,
      });
      progress({ checked: ++checked });
    };
    // Home and the US go first because they decide what the plans are.
    const anchors = [...new Set([home, 'US'])].filter((c) => countries.includes(c));
    let refused = 0;
    const insist = async (country: string): Promise<StorePage> => {
      for (let attempt = 0; attempt < 3 && !signal.aborted; attempt++) {
        try { return await storePage(id, country, signal); } catch { await sleep(attempt * 5000 + 1000); }
      }
      refused++;
      return { found: false, listings: [] };
    };
    const first = await Promise.all(anchors.map(insist));
    first.forEach((page) => book.learn(page.listings));
    anchors.forEach((c, i) => show(c, first[i]));
    if (first.every((p) => !p.listings.length)) return progress(refused ? { blocked: refused, message: 'The App Store is refusing us for now. Scan again later.' } : { message: 'The app sells nothing inside the App Store.' });
    await pool(countries.filter((c) => !anchors.includes(c)), 5, signal, async (country) => {
      try { show(country, await storePage(id, country, signal)); }
      catch { if (!signal.aborted) progress({ checked: ++checked, blocked: ++blocked }); }
    });
  },
};
