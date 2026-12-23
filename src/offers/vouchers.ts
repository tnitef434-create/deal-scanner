import * as cheerio from 'cheerio';
import { plain, siteOf, isMarketplace } from '../core/identify.ts';
import { languageOf } from '../core/countries.ts';
import { memo, votesFor } from '../core/db.ts';
import { get, pool } from '../core/http.ts';
import type { Lead, SourceStatus, Target, Voucher } from '../core/types.ts';
import { textOf, visibleText } from '../prices/extract.ts';
import { namesOtherShop } from './names.ts';
import { couponPages, hiddenCodes } from './coupons.ts';
import { search, type Hit } from './search.ts';

const LOCAL: Record<string, string> = {
  nl: 'kortingscode', de: 'gutscheincode', fr: 'code promo', es: 'código descuento', it: 'codice sconto', pl: 'kod rabatowy', pt: 'cupom desconto', tr: 'indirim kodu',
  sv: 'rabattkod', no: 'rabattkode', nb: 'rabattkode', da: 'rabatkode', fi: 'alennuskoodi', cs: 'slevový kód', hu: 'kuponkód', ro: 'cod reducere',
};

const WORD = String.raw`(?:(?:promo(?:tional)?|coupon|discount|voucher|referral|invite|checkout|student)[\s-]?codes?|codes?|kortingscode|actiecode|vouchercode|gutscheincode|rabattcode|gutschein|code promo|código(?: de)?(?: descuento)?|codice(?: sconto)?|kod(?: rabatowy)?|kupon kodu|rabattkod|rabattkode|rabatkode|cupom)`;
const FILLER = String.raw`(?:\s*(?:is|are|:|=|–|-|“|”|"|'|‘|’|«|»|\(|„))*\s*`;
const AFTER = new RegExp(String.raw`(?<![\p{L}\d])${WORD}${FILLER}([A-Za-z0-9][A-Za-z0-9_-]{2,23})(?![A-Za-z0-9_-])`, 'giu');
const BEFORE = new RegExp(String.raw`(?<![A-Za-z0-9_-])([A-Z0-9][A-Z0-9_-]{3,19})["”’']?\s+(?:promo|coupon|discount|voucher)\s?code`, 'g');

const NOT_CODES = new Set(('CODE CODES COUPON COUPONS PROMO DEAL DEALS DISCOUNT DISCOUNTS VOUCHER VOUCHERS FREE SALE SAVE HERE NONE NULL TRUE FALSE SHOW REVEAL COPY COPIED CLICK APPLY USED USE NEEDED REQUIRED ' +
  'BROWSE BLACK FRIDAY CYBER MONDAY DECEMBER NOVEMBER JANUARY VERIFIED EXPIRED EXCLUSIVE CHECKOUT TODAY ONLY SHOP STORE HTTP HTTPS HTML JSON UTF-8 SHIPPING OFFER OFFERS LIMITED ENDS EXTRA WITH YOUR FROM THIS THAT OTHER ' +
  'ALLE CODE-ACTIVATED TERMS LOGIN SIGN NEWSLETTER BEST NEWS HTTPS COVID IOS ANDROID ASAP ELKE EERST SIMPLYCODES GRABON GOODSHOP CASHBACK REFERRAL STUDENT STUDENTS GIFT GIFTCARD').split(' '));

export function looksLikeCode(raw: string, brand: string): boolean {
  const hasUpper = /[A-Z]/.test(raw), hasLower = /[a-z]/.test(raw), hasDigit = /\d/.test(raw);
  if (raw.length < 4 || raw.length > 20 || !/[A-Za-z]/.test(raw) || !/^[\w-]+$/.test(raw)) return false;
  if (hasLower && (!hasDigit || /^\d/.test(raw))) return false; // an ordinary word, or a shop name like 2dekansje
  if (hasLower && hasUpper && !/^[A-Z][a-z]+\d+$/.test(raw)) return false; // random ids from scripts
  if (/^\d+(ST|ND|RD|TH|GB|MB|TB|HZ|MM|CM|KG|MIN|HRS?|DAYS?|MONTHS?|YEARS?|X|K|D|P|OFF)$/i.test(raw) || /^(GTM|UA|G|AW)-/.test(raw) || /^(19|20)\d\d/.test(raw)) return false;
  if (/^[0-9A-F]{8,}$/i.test(raw) && hasDigit) return false;
  const upper = raw.toUpperCase();
  return !NOT_CODES.has(upper) && plain(raw) !== plain(brand);
}

/** otherShop: the sentence is about a different brand ("25% off at Temu with code X"). */
export interface Found { code: string; claim: string; nearBrand: boolean; discount: boolean; otherShop?: boolean }

/** Coupon sites show only the end of a code behind a "Show code" button. Those endings are not codes. */
const HIDDEN = /(?:show|get|reveal|view|see|copy|toon|pak|bekijk|zeige?n?|voir)\s+(?:the\s+|full\s+|deze\s+|de\s+)?(?:promo |coupon |discount )?code\s*$/i;

const DISCOUNT = /\d{1,3}\s?%|[€£$₺₹]\s?\d+|\d+\s?[€zł]|\d+\s?(?:months?|days?|maand|monate|mois)\s+(?:free|gratis|extra|offerts?)|free (?:shipping|trial|month)/i;

/** Pulls codes with the sentence around them out of plain text. */
export function codesInText(text: string, brand: string): Found[] {
  const out = new Map<string, Found>();
  const wanted = plain(brand);
  for (const pattern of [AFTER, BEFORE]) for (const m of text.matchAll(pattern)) {
    const code = m[1];
    if (!looksLikeCode(code, brand)) continue;
    const at = m.index + m[0].indexOf(code);
    const around = text.slice(Math.max(0, at - 170), at + code.length + 130);
    if (HIDDEN.test(text.slice(Math.max(0, at - 40), at))) continue;
    if (/\b(expired|no longer (?:works|valid)|verlopen|abgelaufen|expiré)\b/i.test(around)) continue;
    const start = Math.max(0, at - 110);
    let claim = text.slice(start, at + code.length + 90);
    if (start > 0) claim = claim.replace(/^.*?(?:[.!?|•]\s+|\s)/, '');
    claim = claim.replace(/\s\S*$/, '').trim();
    const found = { code, claim, nearBrand: plain(around).includes(wanted), discount: DISCOUNT.test(around), otherShop: namesOtherShop(text.slice(Math.max(0, at - 90), at + code.length + 60), brand) };
    // A short plain word in capitals is usually another shop's name from a menu.
    if (/^[A-Z]{4,6}$/.test(code) && !(found.nearBrand && found.discount)) continue;
    const old = out.get(code);
    if (!old || Number(found.nearBrand) + Number(found.discount) > Number(old.nearBrand) + Number(old.discount)) out.set(code, found);
  }
  return [...out.values()];
}

export function codesInPage(html: string, brand: string): Found[] {
  const $ = cheerio.load(html);
  const found = codesInText(visibleText($), brand);
  const add = (code: string | undefined, claim: string) => {
    code = code?.trim().replace(/[.,;:!]+$/, '');
    if (code && looksLikeCode(code, brand) && !found.some((f) => f.code === code)) {
      found.push({ code, claim: claim.replace(/\s+/g, ' ').trim().slice(0, 180), nearBrand: plain(claim).includes(plain(brand)), discount: DISCOUNT.test(claim), otherShop: namesOtherShop(claim, brand) });
    }
  };
  $('[data-clipboard-text], [data-coupon-code], [data-coupon], [data-promo-code], [data-voucher-code]').each((_, el) => {
    const code = ['data-clipboard-text', 'data-coupon-code', 'data-coupon', 'data-promo-code', 'data-voucher-code'].map((a) => $(el).attr(a)).find(Boolean);
    add(code, $(el).closest('article, li, section, div[class*="coupon"], div[class*="offer"]').first().toArray().map(textOf).join('') || textOf($(el).parent()[0]));
  });
  for (const m of html.matchAll(/\\?"(?:couponCode|voucherCode|promoCode|promo_code|coupon_code|discountCode)\\?"\s*:\s*\\?"([A-Za-z0-9_-]{4,20})\\?"/g)) {
    const near = html.slice(Math.max(0, m.index - 500), m.index + 500);
    const title = /\\?"(?:title|name|headline|description)\\?"\s*:\s*\\?"([^"\\]{8,160})/.exec(near)?.[1] ?? '';
    add(m[1], title);
  }
  // A long list also has codes of other shops. Keep the ones that name this brand.
  const start = plain(brand).slice(0, 4);
  return found.length > 6 ? found.filter((f) => f.nearBrand || plain(f.code).includes(start)) : found;
}

interface PageCodes { url: string; site: string; about: boolean; fresh: boolean; codes: Found[] }

export function rank(pages: PageCodes[], target: Pick<Target, 'domain' | 'brand'>, votes: Map<string, { up: number; down: number }>): Voucher[] {
  const all = new Map<string, { code: string; best: Found; pages: PageCodes[] }>();
  for (const page of pages) for (const f of page.codes) {
    if (!f.nearBrand && !page.about) continue;
    const key = f.code.toUpperCase();
    const entry = all.get(key) ?? all.set(key, { code: f.code, best: f, pages: [] }).get(key)!;
    entry.pages.push(page);
    if (Number(f.nearBrand) + Number(f.discount) > Number(entry.best.nearBrand) + Number(entry.best.discount)) entry.best = f;
  }
  return [...all.values()].map(({ code, best, pages }) => {
    const bySite = [...new Map(pages.map((p) => [p.site, p])).values()];
    const official = bySite.some((p) => p.site === target.domain);
    const v = votes.get(code) ?? { up: 0, down: 0 };
    const score = Math.max(0, Math.min(100, 10 + (official ? 45 : 0) + Math.min(3, bySite.length - 1) * 18 + (best.nearBrand ? 10 : -5) + (best.discount ? 10 : 0) +
      (best.otherShop && !official ? -30 : 0) + (pages.some((p) => p.fresh) ? 5 : 0) + Math.min(40, v.up * 20) - Math.min(60, v.down * 25)));
    const label: Voucher['label'] = score >= 60 ? 'Likely' : score >= 40 ? 'Possible' : 'Long shot';
    return { code, claim: best.claim, score, label, official, votes: v, sources: bySite.map((p) => ({ url: p.url, site: p.site })) };
  }).filter((v) => v.score > 5).sort((a, b) => b.score - a.score);
}

export async function findVouchers(target: Target, home: string, signal: AbortSignal, report: {
  progress(p: Partial<SourceStatus>): void; vouchers(list: Voucher[]): void; leads(list: Lead[]): void;
}) {
  const name = target.brand;
  const onShop = isMarketplace(target.host) && !target.appStoreId && !target.playId;
  const store = onShop ? target.brand.replace(/^Steampowered$/, 'Steam') : name;
  const month = new Date().toLocaleString('en', { month: 'long', year: 'numeric' });
  const year = String(new Date().getFullYear());
  const local = LOCAL[languageOf(home)];
  const queries = [`${store} promo code ${month}`, ...(local ? [`${store} ${local} ${year}`] : []), `${store} discount code that works ${month}`, `${store} referral OR creator code new customer ${year}`, `"${store}" coupon code reddit ${year}`];

  const pages: PageCodes[] = [];
  const votes = votesFor(target.domain);
  const publish = () => report.vouchers(rank(pages, target, votes).slice(0, 40));
  const about = (s: string) => plain(s).includes(plain(store));
  const fresh = (s: string) => new RegExp(`${month.split(' ')[0]}.{0,12}${year}|${month.split(' ')[0].slice(0, 3)} ${year}`, 'i').test(s);

  const hits = new Map<string, Hit>();
  let message: string | undefined;
  for (const q of queries) {
    try {
      for (const h of await search(q, home, signal, target.search)) if (!hits.has(h.url)) hits.set(h.url, h);
    } catch (err) {
      if (signal.aborted) return;
      message = (err as Error).message;
      break;
    }
  }
  const relevant = [...hits.values()].filter((h) => about(h.title + h.url + h.snippet));
  for (const h of relevant) {
    pages.push({ url: h.url, site: siteOf(new URL(h.url).hostname), about: about(h.title), fresh: fresh(h.title + h.snippet), codes: codesInText(`${h.title}. ${h.snippet}`, store) });
  }
  if (target.html && !onShop) pages.push({ url: target.finalUrl, site: target.domain, about: true, fresh: true, codes: codesInPage(target.html, store) });
  publish();

  const own = isMarketplace(target.host) ? [] : ['coupon', 'promo', 'deals'].map((p) => `https://${target.host}/${p}`);
  const known = isMarketplace(target.host) ? [] : couponPages(target.domain);
  const reveal = new Map<string, Lead[]>();
  const urls = [...new Set([...known, ...(target.blocked ? [] : own), ...relevant.slice(0, 40).map((h) => h.url)])].filter((u) => !/youtube\.com|tiktok\.com|facebook\.com|instagram\.com/.test(u));
  let checked = 0, blocked = 0;
  report.progress({ total: urls.length, message });
  await pool(urls, 12, signal, async (url) => {
    try {
      const result = await memo(`codes5:${plain(store)}:${url}`, 12, async () => {
        const page = await get(url, { signal });
        if (page.blocked) throw new Error('blocked');
        if (page.status !== 200) return { title: '', codes: [] as Found[], reveal: [] as Lead[] };
        return { title: cheerio.load(page.text)('title').first().text().replace(/\s+/g, ' ').trim(), codes: codesInPage(page.text, store), reveal: hiddenCodes(page.text, page.url, siteOf(new URL(url).hostname), store, known.includes(url)) };
      });
      // A page listing dozens of "codes" is a catalogue of other shops, not a source.
      if (result.codes.length <= 40) pages.push({ url, site: siteOf(new URL(url).hostname), about: about(result.title + new URL(url).pathname), fresh: fresh(result.title), codes: result.codes });
      if (about(result.title) && !/not found/i.test(result.title)) reveal.set(url, result.reveal);
      publish();
    } catch { if (!signal.aborted) blocked++; }
    report.progress({ checked: ++checked, blocked, found: rank(pages, target, votes).length });
  });
  const withCodes = new Set(pages.filter((p) => p.codes.length).map((p) => p.url));
  // The best offer of every site first, then the second best.
  const lists = [...reveal.values()];
  const behindButton = [0, 1, 2].flatMap((i) => lists.flatMap((l) => l[i] ?? [])).slice(0, 24);
  report.leads([...behindButton, ...relevant.filter((h) => !withCodes.has(h.url) && !known.includes(h.url) && /coupon|promo|code|deal|discount|korting|voucher|gutschein|rabatt|sale|%/i.test(h.title + h.snippet))
    .slice(0, 8).map((h) => ({ title: h.title, url: h.url, site: siteOf(new URL(h.url).hostname), snippet: h.snippet }))]);
}
