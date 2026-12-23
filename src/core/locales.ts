import * as cheerio from 'cheerio';
import { MAIN, isCountry, isLanguage, languageOf } from './countries.ts';

export interface Variant { country: string; url: string }

const AMAZON: Record<string, string> = {
  US: 'com', GB: 'co.uk', DE: 'de', FR: 'fr', IT: 'it', ES: 'es', NL: 'nl', SE: 'se', PL: 'pl', BE: 'com.be', IE: 'ie', TR: 'com.tr', AE: 'ae', SA: 'sa',
  EG: 'eg', IN: 'in', JP: 'co.jp', CA: 'ca', MX: 'com.mx', BR: 'com.br', AU: 'com.au', SG: 'sg', ZA: 'co.za',
};
export const amazonAsin = (url: string) => /\/(?:dp|gp\/product|gp\/aw\/d)\/([A-Z0-9]{10})(?=[/?]|$)/i.exec(url)?.[1]?.toUpperCase();

export interface LocalePattern { how: string; urls(country: string): string[] }

function localeSegment(segment: string): { country: string; order: 'lang-country' | 'country-lang'; sep: string; upper: boolean } | null {
  const m = /^([a-z]{2})([-_])([a-z]{2})$/i.exec(segment);
  if (!m) return null;
  const [, a, sep, b] = m;
  if (isLanguage(a) && isCountry(b)) return { country: b.toUpperCase(), order: 'lang-country', sep, upper: b === b.toUpperCase() };
  if (isCountry(a) && isLanguage(b)) return { country: a.toUpperCase(), order: 'country-lang', sep, upper: a === a.toUpperCase() };
  return null;
}

/** Works out how a site spells its countries, and how to write the same page for another one. */
export function localePattern(raw: string): LocalePattern | null {
  const url = new URL(raw);
  const asin = /(^|\.)amazon\./.test(url.hostname) ? amazonAsin(raw) : undefined;
  if (asin) return { how: 'Amazon shops', urls: (c) => (AMAZON[c] ? [`https://www.amazon.${AMAZON[c]}/dp/${asin}`] : []) };

  const segments = url.pathname.split('/');
  const swap = (index: number, count: number, ...parts: string[]) => {
    const next = new URL(url);
    next.pathname = segments.toSpliced(index, count, ...parts).join('/');
    return next.href;
  };
  for (let i = 1; i < Math.min(segments.length, 4); i++) {
    const locale = localeSegment(segments[i]);
    if (locale) {
      const write = (lang: string, c: string, order: string) => {
        const cc = locale.upper ? c : c.toLowerCase();
        return order === 'lang-country' ? lang + locale.sep + cc : cc + locale.sep + lang;
      };
      const ambiguous = segments[i].slice(0, 2).toLowerCase() === segments[i].slice(3).toLowerCase();
      return {
        how: 'country pages',
        urls: (c) => [...new Set([write(languageOf(c), c, locale.order), write('en', c, locale.order),
          ...(ambiguous ? [write(languageOf(c), c, 'country-lang')] : [])])].map((s) => swap(i, 1, s)),
      };
    }
    const a = segments[i], b = segments[i + 1] ?? '';
    if (/^[a-z]{2}$/i.test(a) && /^[a-z]{2}$/i.test(b)) {
      if (isCountry(a) && isLanguage(b)) return { how: 'country pages', urls: (c) => [swap(i, 2, c.toLowerCase(), languageOf(c)), swap(i, 2, c.toLowerCase(), 'en')] };
      if (isLanguage(a) && isCountry(b)) return { how: 'country pages', urls: (c) => [swap(i, 2, languageOf(c), c.toLowerCase()), swap(i, 2, 'en', c.toLowerCase())] };
    }
  }
  const first = segments[1] ?? '';
  if (/^[a-z]{2}$/i.test(first) && first.toLowerCase() !== 'en' && isCountry(first)) {
    return { how: 'country pages', urls: (c) => [swap(1, 1, c.toLowerCase())] };
  }
  return null;
}

/** Country versions the page itself announces. */
export function announcedVariants(html: string, base: string): Map<string, string> {
  const out = new Map<string, string>();
  const $ = cheerio.load(html);
  $('link[rel~="alternate"][hreflang]').each((_, el) => {
    const m = /^([a-z]{2})[-_]([a-z]{2})$/i.exec($(el).attr('hreflang') ?? '');
    const href = $(el).attr('href');
    if (!m || !href || !isCountry(m[2])) return;
    const country = m[2].toUpperCase();
    if (out.has(country) && m[1].toLowerCase() !== languageOf(country)) return;
    try { out.set(country, new URL(href, base).href); } catch { /* malformed link */ }
  });
  return out;
}

/** The same address on the shop's other national domains (shop.nl, shop.de). Needs a product check afterwards. */
export function domainVariants(raw: string): Variant[] {
  const url = new URL(raw);
  const m = /^(.*?)\.(?:(?:co|com)\.)?([a-z]{2})$/i.exec(url.hostname);
  if (!m || !(isCountry(m[2]) || m[2] === 'uk') || ['ai', 'io', 'co', 'me', 'tv'].includes(m[2])) return [];
  const suffix: Record<string, string> = { GB: 'co.uk', US: 'com', AU: 'com.au', BR: 'com.br', TR: 'com.tr', ZA: 'co.za', MX: 'com.mx', JP: 'co.jp', NZ: 'co.nz', IN: 'in' };
  return MAIN.slice(0, 45).map((country) => {
    const next = new URL(url);
    next.hostname = `${m[1]}.${suffix[country] ?? country.toLowerCase()}`;
    return { country, url: next.href };
  });
}
