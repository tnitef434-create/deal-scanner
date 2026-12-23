import * as cheerio from 'cheerio';
import { MAIN, currencyOf } from '../core/countries.ts';
import { memo } from '../core/db.ts';
import { HttpError, get, getJson, pool } from '../core/http.ts';
import { loadRates, NO_DECIMALS } from '../core/money.ts';
import type { PriceContext, PriceSource } from '../core/types.ts';
import { VariantBook, type Listing } from '../core/variants.ts';
import { structuredPrice } from './extract.ts';

/** Runs one lookup per country and keeps the counters right. */
async function perCountry(ctx: PriceContext, only: string[] | null, work: (country: string) => Promise<void>) {
  const countries = only ? ctx.countries.filter((c) => only.includes(c)) : ctx.countries;
  let checked = 0, blocked = 0, inARow = 0;
  const stop = new AbortController();
  ctx.progress({ total: countries.length });
  await pool(countries, 4, AbortSignal.any([ctx.signal, stop.signal]), async (country) => {
    try { await work(country); inARow = 0; } catch { blocked++; inARow++; }
    if (inARow >= 5 && !stop.signal.aborted) { stop.abort(); ctx.progress({ message: 'The store asked us to slow down, so not every country was checked. Scan again later for the rest.' }); }
    if (!ctx.signal.aborted) ctx.progress({ checked: ++checked, blocked });
  });
}

type Price = { currency: string; initial: number; final: number };
const steamId = (url: string) => /store\.steampowered\.com\/app\/(\d+)/.exec(url)?.[1];
export const steam: PriceSource = {
  id: 'steam', name: 'Steam',
  buying: 'Steam charges the price of the country you live in and wants a payment method from there. Using a VPN to get another price breaks its terms and can lock your account.',
  applies: (t) => Boolean(steamId(t.finalUrl) ?? steamId(t.url)),
  async run(ctx) {
    const id = steamId(ctx.target.finalUrl) ?? steamId(ctx.target.url)!;
    // Steam has one euro price for the whole eurozone, and allows about 200 lookups per five minutes.
    let euro: Promise<Price | null> | undefined;
    const load = (country: string) => memo(`steam:${id}:${country}`, 6, async () => {
      const data = await getJson(`https://store.steampowered.com/api/appdetails?appids=${id}&cc=${country}&filters=price_overview`, { signal: ctx.signal });
      return (data?.[id]?.data?.price_overview ?? null) as Price | null;
    });
    await perCountry(ctx, MAIN, async (country) => {
      const p = await (currencyOf(country) === 'EUR' ? (euro ??= load('DE')) : load(country));
      if (p) ctx.price({
        country, itemKey: 'steam', item: ctx.target.title, amount: p.final / 100, currency: p.currency, confidence: 'exact',
        regular: p.initial > p.final ? p.initial / 100 : undefined, url: `https://store.steampowered.com/app/${id}/?cc=${country.toLowerCase()}`,
      });
    });
  },
};

export const gog: PriceSource = {
  id: 'gog', name: 'GOG',
  buying: 'GOG picks the price from where you are when you buy. The games have no region lock.',
  applies: (t) => /(^|\.)gog\.com$/.test(t.host) && /card-product="\d+"/.test(t.html),
  async run(ctx) {
    const id = /card-product="(\d+)"/.exec(ctx.target.html)![1];
    await perCountry(ctx, MAIN, async (country) => {
      const p = await memo(`gog:${id}:${country}`, 6, async () => {
        const data = await getJson(`https://api.gog.com/products/${id}/prices?countryCode=${country}`, { signal: ctx.signal });
        return (data?._embedded?.prices?.[0] ?? null) as { currency: { code: string }; basePrice: string; finalPrice: string } | null;
      });
      if (!p) return;
      const amount = parseInt(p.finalPrice) / 100, regular = parseInt(p.basePrice) / 100;
      if (amount > 0) ctx.price({ country, itemKey: 'gog', item: ctx.target.title, amount, currency: p.currency.code, confidence: 'exact', regular: regular > amount ? regular : undefined, url: ctx.target.url });
    });
  },
};

const PS_LOCALES = ('en-us en-gb nl-nl de-de fr-fr es-es it-it en-tr en-in pl-pl en-za pt-br es-mx es-ar es-cl es-co es-pe es-cr es-uy en-ae en-sa en-qa en-kw en-hk en-sg en-my ' +
  'en-id en-th ja-jp ko-kr en-tw en-au en-nz en-ca de-at de-ch nl-be en-ie pt-pt en-se en-no en-dk en-fi uk-ua en-ro en-hu en-cz en-gr en-bg en-hr en-sk en-si en-cy en-il en-mt en-is').split(' ');
const psPath = (url: string) => /store\.playstation\.com\/[a-z-]+\/(product|concept)\/([\w-]+)/i.exec(url);
export const playstation: PriceSource = {
  id: 'playstation', name: 'PlayStation Store',
  buying: 'A PlayStation account stays in the country you chose when you made it. You would need a second account there, usually topped up with gift cards from that country.',
  applies: (t) => Boolean(psPath(t.finalUrl) ?? psPath(t.url)),
  async run(ctx) {
    const [, kind, id] = (psPath(ctx.target.finalUrl) ?? psPath(ctx.target.url))!;
    // Product ids differ per region, the concept id does not.
    const concept = kind === 'concept' ? id : /"conceptId":"?(\d+)|"Concept:(\d+)/.exec(ctx.target.html)?.slice(1).find(Boolean);
    const path = concept ? `concept/${concept}` : `product/${id}`;
    const byCountry = new Map(PS_LOCALES.map((l) => [l.slice(3).toUpperCase(), l]));
    await perCountry(ctx, [...byCountry.keys()], async (country) => {
      const url = `https://store.playstation.com/${byCountry.get(country)}/${path}`;
      const p = await memo(`ps:${path}:${country}`, 6, async () => {
        const page = await get(url, { signal: ctx.signal });
        if (page.blocked) throw new Error(page.reason);
        const found = structuredPrice(cheerio.load(page.text));
        if (!found) return null;
        const scale = NO_DECIMALS.has(found.currency) ? 1 : 100;
        const base = [...page.text.matchAll(/"basePriceValue":(\d+),"discountedValue":(\d+),"currencyCode":"(\w+)"/g)]
          .find((m) => m[3] === found.currency && Math.abs(Number(m[2]) / scale - found.amount) < 0.01);
        return { ...found, regular: base && base[1] !== base[2] ? Number(base[1]) / scale : undefined };
      });
      if (p) ctx.price({ country, itemKey: 'ps', item: p.name ?? ctx.target.title, amount: p.amount, currency: p.currency, regular: p.regular, confidence: 'exact', url,
        note: /\(.*(english|korean|chinese|japanese|thai|어|語).*\)/i.test(p.name ?? '') ? `Language edition: ${p.name!.replace(/^.*?\(/, '').replace(/\)$/, '')}` : undefined });
    });
  },
};

const msId = (url: string) => /(?:xbox|microsoft)\.com\/.*?\/((?:9[a-z0-9]{11}|cfq7[a-z0-9]{8}))(?=[/?]|$)/i.exec(url)?.[1]?.toUpperCase();
export function readMicrosoft(data: any): Listing[] {
  const out: Listing[] = [];
  for (const sku of data?.Product?.DisplaySkuAvailabilities ?? []) {
    const product = data.Product.LocalizedProperties?.[0]?.ProductTitle ?? '', option = sku.Sku?.LocalizedProperties?.[0]?.SkuTitle ?? '';
    const name = !option || product.includes(option) ? product : option.includes(product) ? option : `${product}: ${option}`;
    for (const a of sku.Availabilities ?? []) {
      const p = a.OrderManagementData?.Price;
      if (!p || !a.Actions?.includes('Purchase')) continue;
      const amount = p.RecurrencePrice || p.ListPrice || p.MSRP;
      if (amount > 0) out.push({ name, amount, currency: p.CurrencyCode, regular: p.MSRP > amount ? p.MSRP : undefined });
    }
  }
  return out;
}
export const microsoft: PriceSource = {
  id: 'microsoft', name: 'Microsoft Store and Xbox',
  buying: 'Microsoft uses the region of your account and wants a payment method from there. Some games and subscriptions only work in the region where you bought them.',
  applies: (t) => Boolean(msId(t.finalUrl) ?? msId(t.url)),
  async run(ctx) {
    const id = msId(ctx.target.finalUrl) ?? msId(ctx.target.url)!;
    const book = new VariantBook(await loadRates());
    const load = (country: string) => memo(`ms2:${id}:${country}`, 6, async () =>
      readMicrosoft(await getJson(`https://displaycatalog.mp.microsoft.com/v7.0/products/${id}?market=${country}&languages=en-US`, { signal: ctx.signal })
        // Not sold in this country.
        .catch((err) => { if (err instanceof HttpError && err.status === 404) return null; throw err; })));
    book.learn(await load(ctx.home).catch(() => []));
    await perCountry(ctx, null, async (country) => {
      for (const m of book.match(await load(country))) ctx.price({
        country, itemKey: 'ms:' + m.key, item: m.label, amount: m.amount, currency: m.currency, regular: m.regular, confidence: 'exact',
        url: ctx.target.url.replace(/\/[a-z]{2}-[a-z]{2}\//i, `/en-${country.toLowerCase()}/`),
      });
    });
  },
};

const playId = (url: string) => /play\.google\.com\/store\/apps\/details\?.*?\bid=([\w.]+)/.exec(url)?.[1];
export const googlePlay: PriceSource = {
  id: 'play', name: 'Google Play',
  buying: 'Google lets you change your Play country once a year, and only with a payment method from there.',
  applies: (t) => Boolean(playId(t.url)),
  async run(ctx) {
    const id = playId(ctx.target.url)!;
    const load = (country: string) => memo(`play:${id}:${country}`, 12, async () => {
      const page = await get(`https://play.google.com/store/apps/details?id=${id}&gl=${country}&hl=en`, { signal: ctx.signal });
      if (page.blocked) throw new Error(page.reason);
      const p = page.status === 200 ? structuredPrice(cheerio.load(page.text)) : null;
      return p && { amount: p.amount, currency: p.currency };
    });
    if (!(await load(ctx.home))) return ctx.progress({ message: 'The app is free, and Google Play does not publish what its subscriptions cost. The App Store does.' });
    await perCountry(ctx, null, async (country) => {
      const p = await load(country);
      if (p) ctx.price({ country, itemKey: 'play', item: ctx.target.title, ...p, confidence: 'exact', url: `https://play.google.com/store/apps/details?id=${id}&gl=${country}` });
    });
  },
};
