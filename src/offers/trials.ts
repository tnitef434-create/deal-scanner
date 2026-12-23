import * as cheerio from 'cheerio';
import { isMarketplace, plain, siteOf } from '../core/identify.ts';
import { memo } from '../core/db.ts';
import { get, pool } from '../core/http.ts';
import type { Offer, SourceStatus, Target } from '../core/types.ts';
import { visibleText } from '../prices/extract.ts';
import { search } from './search.ts';

const UNIT = '(?:day|week|month|year)s?';
const RULES: { kind: Offer['kind']; pattern: RegExp; title: (m: RegExpMatchArray) => string }[] = [
  { kind: 'trial', pattern: new RegExp(`(\\d{1,3})[\\s-]+(${UNIT})[\\s-]+(?:free[\\s-]+)?trial`, 'gi'), title: (m) => `${m[1]}-${m[2].toLowerCase().replace(/s$/, '')} free trial` },
  { kind: 'trial', pattern: new RegExp(`(\\d{1,2}) (?:extra )?(${UNIT}) (?:for )?free\\b`, 'gi'), title: (m) => `${m[1]} ${m[2].toLowerCase()} free` },
  { kind: 'trial', pattern: new RegExp(`(?:free|try (?:it |us )?(?:for )?free) for (?:the first )?(\\d{1,3}) (${UNIT})`, 'gi'), title: (m) => `Free for ${m[1]} ${m[2].toLowerCase()}` },
  { kind: 'trial', pattern: /(?:try |get )?(\d{1,2}) months (?:of [\w ]{3,30} )?for (?:just |only )?([€$£₹₱]\s?\d+(?:[.,]\d{2})?)/gi, title: (m) => `${m[1]} months for ${m[2]}` },
  { kind: 'trial', pattern: /first (month|week|year) (?:is )?(?:free|on us)/gi, title: (m) => `First ${m[1].toLowerCase()} free` },
  { kind: 'trial', pattern: new RegExp(`(\\d{1,2}) (dagen|weken|maanden|maand|week) gratis|gratis (?:proefperiode|probemonat|testen)`, 'gi'), title: (m) => (m[1] ? `${m[1]} ${m[2]} gratis` : 'Free trial') },
  { kind: 'trial', pattern: /(?:start|get|claim|begin) (?:your |a |my )?free trial/gi, title: () => 'Free trial' },
  { kind: 'student', pattern: /(\d{1,2})\s?% (?:off )?(?:for |with )?(?:a )?student|student (?:discount|pricing|plan|offer)s?/gi, title: (m) => (m[1] ? `${m[1]}% off for students` : 'Student price') },
  { kind: 'yearly', pattern: /(?:save|get|bespaar) (?:up to )?(\d{1,2})\s?% (?:off )?(?:with |on |when |by |if )?(?:you )?(?:pay(?:ing)? |bill(?:ed|ing)? )?(?:an? |the )?(?:annual|yearly|per year|jaarlijks)/gi, title: (m) => `${m[1]}% off when you pay yearly` },
  { kind: 'refund', pattern: /(\d{1,3})[\s-]day money[\s-]back/gi, title: (m) => `${m[1]}-day money-back guarantee` },
  { kind: 'free-plan', pattern: /(?:free (?:forever|plan|tier)|forever free)\b/gi, title: () => 'Free plan' },
  { kind: 'sale', pattern: /(?:save|get|up to|tot)\s+(?:up to\s+)?(\d{2})\s?%(?:\s+(?:off|korting|discount))/gi, title: (m) => `Up to ${m[1]}% off` },
];

export function offersInText(text: string, url: string, official: boolean): Offer[] {
  const out = new Map<string, Offer>();
  for (const rule of RULES) for (const m of text.matchAll(rule.pattern)) {
    const around = text.slice(Math.max(0, m.index - 70), m.index + m[0].length + 90);
    if (/\b(no|not|without|doesn'?t (?:offer|have)|isn'?t|ended|geen|discontinued)\b[^.]{0,30}$/i.test(text.slice(Math.max(0, m.index - 40), m.index))) continue;
    const title = rule.title(m);
    const key = rule.kind + title.toLowerCase();
    if (!out.has(key)) out.set(key, { kind: rule.kind, title, text: around.replace(/^\S*\s/, '').replace(/\s\S*$/, '').trim(), url, official });
  }
  const found = [...out.values()];
  // "Free trial" adds nothing next to "7-day free trial".
  return found.filter((o) => o.title !== 'Free trial' || !found.some((x) => x.kind === 'trial' && x !== o));
}

export async function findTrials(target: Target, home: string, signal: AbortSignal, report: { progress(p: Partial<SourceStatus>): void; offers(list: Offer[]): void }) {
  const all = new Map<string, Offer>();
  const add = (list: Offer[]) => {
    for (const o of list) {
      const key = o.kind + o.title.toLowerCase();
      const old = all.get(key);
      if (!old || (o.official && !old.official)) all.set(key, o);
    }
    const list2 = [...all.values()].sort((a, b) => Number(b.official) - Number(a.official));
    report.offers(list2);
    report.progress({ found: list2.length });
  };
  const market = isMarketplace(target.host);
  if (target.html && !market) add(offersInText(visibleText(cheerio.load(target.html)), target.finalUrl, true));

  const base = `https://${target.host}`;
  const urls = market || target.blocked ? [] : ['/pricing', '/plans', '/premium', '/free-trial', '/students', '/student', '/education', '/deals'].map((p) => base + p);
  if (target.appStoreId) urls.push(`https://apps.apple.com/us/app/id${target.appStoreId}`);
  let checked = 0, blocked = 0, message: string | undefined;
  report.progress({ total: urls.length + 1 });
  const step = () => report.progress({ checked: ++checked, blocked, message });

  await Promise.all([
    pool(urls, 3, signal, async (url) => {
      try {
        add(await memo(`trial:${url}`, 12, async () => {
          const page = await get(url, { signal });
          if (page.blocked) throw new Error('blocked');
          // Many sites answer an unknown address with their home page.
          return page.status === 200 ? offersInText(visibleText(cheerio.load(page.text)), page.url, true) : [];
        }));
      } catch { blocked++; }
      if (!signal.aborted) step();
    }),
    (async () => {
      const name = market && !target.appStoreId ? target.title : target.brand;
      if (!market || target.appStoreId) try {
        for (const h of await search(`${name} free trial OR student discount ${new Date().getFullYear()}`, home, signal)) {
          if (!plain(h.title + h.url).includes(plain(name))) continue;
          add(offersInText(`${h.title}. ${h.snippet}`, h.url, siteOf(new URL(h.url).hostname) === target.domain));
        }
      } catch (err) { message = (err as Error).message; }
      if (!signal.aborted) step();
    })(),
  ]);
}
