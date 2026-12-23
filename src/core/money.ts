import { memo, readMemo } from './db.ts';
import { getJson } from './http.ts';

const DOLLARS = new Set('USD CAD AUD NZD SGD HKD TWD MXN COP CLP ARS UYU BBD BSD BZD BMD BND KYD FJD GYD JMD LRD NAD SBD SRD TTD XCD DOP NIO'.split(' '));
const KRONA = new Set(['SEK', 'NOK', 'DKK', 'ISK']);
const THREE_DECIMALS = new Set(['KWD', 'BHD', 'OMR', 'JOD', 'TND', 'IQD', 'LYD']);
export const NO_DECIMALS = new Set('JPY KRW VND CLP PYG UGX XOF XAF RWF IDR COP HUF ISK'.split(' '));

/** Order matters: longer markers first, so "R$" is not read as "$". */
const MARKERS: [RegExp, string | ((home: string) => string)][] = [
  [/R\$/, 'BRL'], [/US\$/i, 'USD'], [/C\$|CA\$/, 'CAD'], [/A\$|AU\$/, 'AUD'], [/NZ\$/, 'NZD'], [/HK\$/, 'HKD'], [/NT\$/, 'TWD'], [/S\$/, 'SGD'], [/MX\$/, 'MXN'],
  [/€/, 'EUR'], [/£/, (h) => (h === 'EGP' ? 'EGP' : 'GBP')], [/₺|\bTL\b/, 'TRY'], [/₹|\bRs\.?(?=\s?\d)/, (h) => (['PKR', 'LKR', 'NPR', 'MUR'].includes(h) ? h : 'INR')],
  [/₦/, 'NGN'], [/₩/, 'KRW'], [/₫|đ/i, 'VND'], [/₴/, 'UAH'], [/₽/, 'RUB'], [/₸/, 'KZT'], [/₪/, 'ILS'], [/฿/, 'THB'], [/₱/, 'PHP'], [/₡/, 'CRC'], [/₾/, 'GEL'],
  [/zł/i, 'PLN'], [/Kč/i, 'CZK'], [/\bFt\b/, 'HUF'], [/\blei\b/i, 'RON'], [/лв/, 'BGN'], [/S\/\.?/, 'PEN'], [/\bRM(?=\s?\d)/, 'MYR'], [/\bRp/, 'IDR'], [/\bFr\.|\bSFr/, 'CHF'],
  [/¥|￥|元|円/, (h) => (h === 'CNY' ? 'CNY' : 'JPY')], [/\bkr\b/i, (h) => (KRONA.has(h) ? h : 'SEK')],
  [/\bR(?=\s?\d)/, 'ZAR'], [/\$/, (h) => (DOLLARS.has(h) ? h : 'USD')],
];

const ISO = /(?<![A-Za-z])(USD|EUR|GBP|CHF|AED|SAR|QAR|KWD|BHD|OMR|EGP|MAD|KES|NGN|ZAR|TRY|INR|PKR|LKR|BDT|IDR|MYR|PHP|THB|VND|TWD|HKD|SGD|AUD|NZD|CAD|MXN|BRL|ARS|CLP|COP|PEN|UYU|CRC|PLN|CZK|HUF|RON|BGN|RSD|SEK|NOK|DKK|ISK|UAH|KZT|GEL|ILS|JPY|KRW|CNY|TZS|UGX|GHS|DZD|TND|JOD|LBP|XOF|XAF)(?![A-Za-z])/;

export function parseNumber(raw: string, currency = ''): number | null {
  let s = raw.replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x660)).replace(/٫/g, '.').replace(/٬/g, ',').replace(/[\s\u00a0\u202f'’]/g, '');
  if (!/^\d[\d.,]*$/.test(s)) return null;
  s = s.replace(/[.,]+$/, '');
  const last = Math.max(s.lastIndexOf('.'), s.lastIndexOf(','));
  if (last >= 0) {
    const tail = s.length - last - 1;
    const separators = s.replace(/\d/g, '');
    const thousands = tail === 3 && !(THREE_DECIMALS.has(currency) && separators.length === 1 && separators === '.');
    const repeated = separators.length > 1 && new Set(separators).size === 1;
    s = thousands || repeated ? s.replace(/[.,]/g, '') : s.slice(0, last).replace(/[.,]/g, '') + '.' + s.slice(last + 1);
  }
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

export interface Money { amount: number; currency: string }

/** Reads prices the way shops write them: "₺1.299,99", "149,99 zł", "Rp 499ribu", "R$ 149,90". */
export function parsePrice(text: string, homeCurrency: string): Money | null {
  const clean = text.replace(/[\u200e\u200f\u061c]/g, '').trim();
  const digits = /[\d٠-٩](?:[\d٠-٩.,٫٬\s\u00a0\u202f'’]*[\d٠-٩])?/.exec(clean)?.[0];
  if (!digits) return null;
  let currency = ISO.exec(clean)?.[1];
  if (!currency) for (const [marker, value] of MARKERS) {
    if (marker.test(clean)) { currency = typeof value === 'string' ? value : value(homeCurrency); break; }
  }
  currency ??= homeCurrency;
  const scale = /\d\s?(ribu|rb)\b/i.test(clean) ? 1000 : /\d\s?(juta|jt)\b/i.test(clean) ? 1e6 : 1;
  // "Rp 1,189juta" is 1.189 million, so in front of a scale word the comma is a decimal point.
  const n = scale > 1 && /^\d+[.,]\d+$/.test(digits) ? Number(digits.replace(',', '.')) : parseNumber(digits, currency);
  if (n === null) return null;
  return { amount: n * scale, currency };
}

const AMOUNT = String.raw`\d{1,3}(?:[.,\u00a0\u202f ]\d{3})*(?:[.,]\d{1,2})?|\d+(?:[.,]\d{1,2})?`;
const SYMBOL = String.raw`(?:R\$|US\$|CA?\$|AU?\$|NZ\$|HK\$|NT\$|S\$|MX\$|S\/|RM|Rp|CHF|[€£₺₹₦₩₫₴₽₸₪฿₱₡₾¥$])`;
const SUFFIX = String.raw`(?:€|zł|Kč|Ft|lei|kr|TL|₫|₴|₽|₸|₺|円|元)`;
const VISIBLE = new RegExp(`${SYMBOL}\\s?(?:${AMOUNT})|(?:${AMOUNT})\\s?${SUFFIX}(?![A-Za-z])`, 'g');

/** Every price written in running text, in reading order. */
export function findPrices(text: string, homeCurrency: string): (Money & { index: number; raw: string })[] {
  return [...text.matchAll(VISIBLE)].flatMap((m) => {
    const money = parsePrice(m[0], homeCurrency);
    return money ? [{ ...money, index: m.index, raw: m[0] }] : [];
  });
}

// ---- exchange rates -----------------------------------------------------

export type Rates = Record<string, number>;
let current: { rates: Rates; at: number } | undefined;

/** Units of each currency for one euro. Refreshed twice a day, and falls back to the last known set. */
export async function loadRates(): Promise<Rates> {
  if (current && Date.now() - current.at < 3_600_000) return current.rates;
  let rates: Rates;
  try {
    rates = await memo('fx', 12, async () => (await getJson<{ rates: Rates }>('https://open.er-api.com/v6/latest/EUR')).rates);
  } catch (err) {
    const old = readMemo<Rates>('fx');
    if (!old) throw new Error('Could not load exchange rates. Check your internet connection.', { cause: err });
    rates = old;
  }
  current = { rates, at: Date.now() };
  return rates;
}

export function convert(amount: number, from: string, to: string, rates: Rates): number | null {
  return rates[from] && rates[to] ? (amount / rates[from]) * rates[to] : null;
}
