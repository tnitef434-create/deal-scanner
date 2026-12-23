import * as cheerio from 'cheerio';
import { config } from '../config.ts';
import { MAIN, currencyOf, languageOf } from '../core/countries.ts';
import { memo } from '../core/db.ts';
import { get, pool } from '../core/http.ts';
import { announcedVariants, domainVariants, localePattern } from '../core/locales.ts';
import { convert, loadRates } from '../core/money.ts';
import type { PriceContext, PriceSource } from '../core/types.ts';
import { microsoft } from './games.ts';
import { pagePrice, structuredPrice, type PagePrice } from './extract.ts';

const words = (s = '') => new Set(s.toLowerCase().normalize('NFKD').match(/[\p{L}\p{N}]{2,}/gu) ?? []);
export function similarNames(a?: string, b?: string): boolean {
  const x = words(a), y = words(b);
  if (!x.size || !y.size) return false;
  const shared = [...x].filter((w) => y.has(w)).length;
  return shared / Math.min(x.size, y.size) >= 0.5;
}

/** Product number at the end of an address, like "00263850" in ".../billy-wit-00263850/". */
export const productToken = (url: string) => new URL(url).pathname.match(/(?=[a-z]*\d)[a-z\d]{6,}/gi)?.at(-1)?.toLowerCase();

function sameProduct(home: PagePrice, there: PagePrice, homeUrl: string, thereUrl: string, strict: boolean): boolean {
  const token = productToken(homeUrl);
  if (token) { if (thereUrl.toLowerCase().includes(token)) return true; if (!strict) return false; }
  if (home.ids.some((id) => there.ids.includes(id))) return true;
  if (home.name && there.name && similarNames(home.name, there.name)) return true;
  return !strict && !token;
}

const isPlatform = (host: string) => /(^|\.)(apps\.apple\.com|play\.google\.com|steampowered\.com|gog\.com|playstation\.com|xbox\.com)$/.test(host);

export const website: PriceSource = {
  id: 'website', name: 'The site’s own country pages',
  buying: 'You buy from the shop in that country. Check that it ships to you or accepts your card. Inside the EU a shop may not refuse you for living in another EU country, but it does not have to deliver to you.',
  applies: (t) => !isPlatform(t.host) && !microsoft.applies(t),
  async run(ctx: PriceContext) {
    const { target, home, signal, price, progress } = ctx;
    const base = target.finalUrl;
    const announced = announcedVariants(target.html, base);
    const pattern = localePattern(base) ?? localePattern(target.url);
    const rates = await loadRates();

    const candidates = new Map<string, string[]>();
    for (const c of ctx.countries.filter((c) => MAIN.includes(c))) {
      const urls = announced.has(c) ? [announced.get(c)!] : pattern?.urls(c) ?? [];
      if (urls.length) candidates.set(c, urls);
    }
    let strict = false;
    if (!candidates.size) {
      strict = true;
      if (structuredPrice(cheerio.load(target.html))) for (const v of domainVariants(base)) candidates.set(v.country, [v.url]);
    }

    let checked = 0, blocked = 0, found = 0;
    let reference: (PagePrice & { url: string; euros: number }) | null = null;
    const offer = (country: string, p: PagePrice, url: string) => {
      found++;
      price({
        country, itemKey: 'site', item: target.title || target.brand, amount: p.amount, currency: p.currency, regular: p.regular, url,
        confidence: p.how === 'structured' ? 'exact' : 'estimated',
        note: p.how === 'visible' ? (p.monthly ? 'First monthly price on the page, so check which plan it is' : 'First price on the page, so check what it is for') : p.from ? 'Lowest of several options' : undefined,
      });
    };
    const read = async (country: string): Promise<{ price: PagePrice; url: string } | null> => {
      for (const url of candidates.get(country) ?? []) {
        const hit = await memo(`site:${url}`, 6, async () => {
          const page = await get(url, { signal, language: `${languageOf(country)}-${country}` });
          if (page.blocked) throw new Error('blocked');
          if (page.status !== 200) return null;
          const marker = /\/([a-z]{2}[-_][a-z]{2}|[a-z]{2}\/[a-z]{2}|[a-z]{2})(?=\/|$)/i.exec(new URL(url).pathname)?.[0];
          const redirected = marker && !new URL(page.url).pathname.toLowerCase().includes(marker.toLowerCase());
          const p = redirected ? null : pagePrice(page.text, currencyOf(country), new URL(page.url).hostname);
          return p && { price: p, url: page.url };
        });
        if (hit) return hit;
      }
      return null;
    };

    // The pasted page itself is the price to beat.
    const own = target.blocked ? null : pagePrice(target.html, currencyOf(home), target.host);
    if (own && rates[own.currency]) reference = { ...own, url: base, euros: convert(own.amount, own.currency, 'EUR', rates)! };
    const homePage = await read(home).catch(() => null);
    if (homePage && rates[homePage.price.currency] && (!reference || sameProduct(reference, homePage.price, base, homePage.url, strict))) {
      reference = { ...homePage.price, url: homePage.url, euros: convert(homePage.price.amount, homePage.price.currency, 'EUR', rates)! };
    }
    if (reference) offer(home, reference, reference.url);

    if (candidates.size) {
      const list = [...candidates.keys()].filter((c) => c !== home);
      progress({ total: list.length });
      let misses = 0;
      const stop = new AbortController();
      await pool(list, 3, AbortSignal.any([signal, stop.signal]), async (country) => {
        try {
          const there = await read(country);
          const euros = there && convert(there.price.amount, there.price.currency, 'EUR', rates);
          const fits = there && euros && (!reference || (reference.how === there.price.how && Boolean(reference.monthly) === Boolean(there.price.monthly) && sameProduct(reference, there.price, reference.url, there.url, strict) &&
            euros / reference.euros > 0.08 && euros / reference.euros < 6));
          if (fits) offer(country, there.price, there.url); else misses++;
        } catch { blocked++; misses++; }
        progress({ checked: ++checked, blocked });
        if (misses >= 15 && found <= 1) stop.abort();
      });
    }

    // Shopify shops can show another country's price on the same address.
    if (/cdn\.shopify\.com/.test(target.html) && /\/products\//.test(base) && found <= 1) {
      let same = 0;
      progress({ total: MAIN.length, checked: 0 });
      checked = 0;
      const stop = new AbortController();
      await pool(MAIN.filter((c) => c !== home), 2, AbortSignal.any([signal, stop.signal]), async (country) => {
        const url = new URL(base);
        url.searchParams.set('country', country);
        try {
          const p = await memo(`shopify:${url.href}`, 6, async () => {
            const page = await get(url.href, { signal });
            if (page.blocked) throw new Error('blocked');
            return structuredPrice(cheerio.load(page.text));
          });
          if (p && reference && p.currency === reference.currency && p.amount === reference.amount) same++;
          if (p) offer(country, p, url.href);
        } catch { blocked++; }
        progress({ checked: ++checked, blocked });
        if (blocked >= 5) { stop.abort(); progress({ message: 'The shop asked us to slow down, so not every country was checked. Scan again later for the rest.' }); }
        if (same >= 8 && same === checked) { stop.abort(); progress({ message: 'This shop charges the same price everywhere.' }); }
      });
      return;
    }

    if (config.proxyTemplate && found <= 1) {
      progress({ total: MAIN.length, checked: 0 });
      checked = 0;
      await pool(MAIN.filter((c) => c !== home), 3, signal, async (country) => {
        try {
          const page = await get(base, { signal, country, language: `${languageOf(country)}-${country}` });
          const p = page.blocked ? null : pagePrice(page.text, currencyOf(country), target.host);
          if (page.blocked) blocked++;
          if (p) offer(country, p, page.url);
        } catch { blocked++; }
        progress({ checked: ++checked, blocked });
      });
    }

    if (target.blocked && !found) progress({ message: `The site’s own pages could not be read: ${target.blockReason}.` });
    else if (found <= 1 && !candidates.size) progress({ message: 'The site has no separate country pages. Prices that depend on your location need a proxy to be seen.' });
    else if (!found) progress({ message: 'The site’s country pages show no price that can be read.' });
  },
};
