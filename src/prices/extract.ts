import * as cheerio from 'cheerio';
import { findPrices, parseNumber, parsePrice, type Money } from '../core/money.ts';

export interface PagePrice extends Money { how: 'structured' | 'visible'; name?: string; ids: string[]; regular?: number; from?: boolean; monthly?: boolean }

const arr = <T>(v: T | T[] | undefined | null): T[] => (v == null ? [] : Array.isArray(v) ? v : [v]);
const isType = (node: any, ...types: string[]) => arr(node?.['@type']).some((t) => types.includes(String(t)));

function* walk(node: any, depth = 0): Generator<any> {
  if (!node || typeof node !== 'object' || depth > 8) return;
  if (Array.isArray(node)) { for (const n of node) yield* walk(n, depth + 1); return; }
  yield node;
  for (const key of ['@graph', 'mainEntity', 'hasVariant', 'itemOffered']) if (node[key]) yield* walk(node[key], depth + 1);
}

export function jsonLd($: cheerio.CheerioAPI): any[] {
  const out: any[] = [];
  $('script[type="application/ld+json"]').each((_, el) => {
    try { out.push(...walk(JSON.parse($(el).text()))); } catch { /* broken markup on the site's side */ }
  });
  return out;
}

const toNumber = (v: unknown, currency: string) => (typeof v === 'number' ? v : typeof v === 'string' ? parseNumber(v.trim(), currency) : null);

/** Prices the shop publishes for machines. These are the reliable ones. */
export function structuredPrice($: cheerio.CheerioAPI): PagePrice | null {
  for (const node of jsonLd($)) {
    if (!isType(node, 'Product', 'SoftwareApplication', 'MobileApplication', 'Service', 'Course', 'Book', 'VideoGame')) continue;
    const prices: { amount: number; currency: string }[] = [];
    for (const offer of arr<any>(node.offers).flatMap((o) => (o?.offers && o.lowPrice == null ? arr<any>(o.offers) : [o]))) {
      const spec = arr<any>(offer?.priceSpecification)[0];
      const currency = String(offer?.priceCurrency ?? spec?.priceCurrency ?? '').toUpperCase();
      const amount = toNumber(offer?.price ?? offer?.lowPrice ?? spec?.price, currency);
      if (amount && currency.length === 3) prices.push({ amount, currency });
    }
    if (!prices.length) continue;
    const low = prices.reduce((a, b) => (b.amount < a.amount ? b : a));
    return {
      ...low, how: 'structured', name: typeof node.name === 'string' ? node.name : undefined,
      from: prices.some((p) => p.amount !== low.amount),
      ids: ['sku', 'gtin', 'gtin13', 'gtin14', 'gtin8', 'mpn', 'productID'].map((k) => node[k]).filter(Boolean).map(String),
    };
  }
  const meta = (name: string) => $(`meta[property="${name}"], meta[name="${name}"]`).attr('content');
  for (const prefix of ['product:price', 'og:price', 'product:sale_price']) {
    const currency = (meta(prefix + ':currency') ?? '').toUpperCase();
    const amount = toNumber(meta(prefix + ':amount'), currency);
    if (amount && currency.length === 3) return { amount, currency, how: 'structured', name: meta('og:title'), ids: [] };
  }
  const item = $('[itemprop="price"]').first();
  const currency = ($('[itemprop="priceCurrency"]').first().attr('content') ?? '').toUpperCase();
  const amount = toNumber(item.attr('content') ?? item.text(), currency);
  if (amount && currency.length === 3) return { amount, currency, how: 'structured', name: meta('og:title'), ids: [] };
  return null;
}

export function amazonPrice($: cheerio.CheerioAPI, homeCurrency: string): PagePrice | null {
  const read = (selector: string) => $(selector).toArray().map((el) => $(el).text().trim()).find((t) => /\d/.test(t));
  const now = read('#corePriceDisplay_desktop_feature_div .priceToPay, #corePrice_feature_div .a-offscreen, #corePriceDisplay_desktop_feature_div .a-offscreen');
  const money = now && parsePrice(now, homeCurrency);
  if (!money) return null;
  const was = read('#corePriceDisplay_desktop_feature_div .basisPrice .a-offscreen');
  const regular = was ? parsePrice(was, homeCurrency)?.amount : undefined;
  return { ...money, how: 'structured', name: $('#productTitle').text().trim() || undefined, ids: [], regular: regular && regular > money.amount ? regular : undefined };
}

/** Text as a visitor reads it, with a space between elements. */
export const visibleText = ($: cheerio.CheerioAPI): string => textOf($.root()[0]);
export function textOf(root: any): string {
  const parts: string[] = [];
  const visit = (node: any) => {
    if (node.type === 'text') parts.push(node.data);
    else if (node.type === 'root' || (node.type === 'tag' && !['script', 'style', 'noscript', 'svg', 'template', 'iframe'].includes(node.name))) node.children.forEach(visit);
  };
  if (root) visit(root);
  return parts.join(' ').replace(/\s+/g, ' ').trim();
}

const MONTH = '(?:month|mo\\b|mth|maand|mnd|monat|mois|mes\\b|mese|mês|miesiąc|mies|ay\\b|tháng|måned|mån|md\\b|měsíc|mesiac|hó\\b|lună|mjesec|mesec|месяц|місяць|bulan|เดือน|月|월|kuukau|kk\\b)';
const PER_MONTH_AFTER = new RegExp(`^\\s?\\*?\\s?(?:/|per|pro|par|al|por|a|w|za|/ ?1)?\\s?${MONTH}`, 'i');
const PER_MONTH_BEFORE = /(?:ayda|aylık|monthly|maandelijks|monatlich|mensuel|mensual|mensile|mensal|miesięcznie)\s*:?\s*$/i;

/**
 * Last resort: a price a visitor would read, in the currency we expect.
 * A price "per month" wins over the first one, because pages open with
 * introductory offers ("3 months for ₱85, then ₱169 / month").
 */
export function visiblePrice($: cheerio.CheerioAPI, currency: string): PagePrice | null {
  const text = visibleText($);
  const prices = findPrices(text, currency).filter((p) => p.currency === currency && p.amount > 0);
  const monthly = prices.find((p) => PER_MONTH_AFTER.test(text.slice(p.index + p.raw.length, p.index + p.raw.length + 16)) || PER_MONTH_BEFORE.test(text.slice(Math.max(0, p.index - 16), p.index)));
  const pick = monthly ?? prices[0];
  return pick ? { amount: pick.amount, currency, how: 'visible', ids: [], monthly: Boolean(monthly) } : null;
}

export function pagePrice(html: string, currency: string, host = ''): PagePrice | null {
  const $ = cheerio.load(html);
  // Amazon pages are full of other products' prices, so only its own price box counts.
  if (/(^|\.)amazon\./.test(host)) return amazonPrice($, currency);
  return structuredPrice($) ?? visiblePrice($, currency);
}
