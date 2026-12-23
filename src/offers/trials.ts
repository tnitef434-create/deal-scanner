import * as cheerio from 'cheerio';
import { isMarketplace, plain, siteOf } from '../core/identify.ts';
import { memo } from '../core/db.ts';
import { get, pool } from '../core/http.ts';
import type { Offer, SourceStatus, Target } from '../core/types.ts';
import { visibleText } from '../prices/extract.ts';
import { audienceOf, isOver } from './audience.ts';
import { reportedOffers } from './reported.ts';
import { search } from './search.ts';

const NUMBERS: Record<string, string> = { a: '1', an: '1', one: '1', two: '2', three: '3', four: '4', five: '5', six: '6', nine: '9', twelve: '12', een: '1', één: '1', twee: '2', drie: '3' };
const N = '(\\d{1,3}|a|an|one|two|three|four|five|six|nine|twelve)';
const UNIT = '(?:day|week|month|year)s?';
const free = (n: string, unit: string) => {
  const count = NUMBERS[n.toLowerCase()] ?? String(Number(n)), one = unit.toLowerCase().replace(/s$/, '');
  return `${count} ${one}${count === '1' ? '' : 's'} free`;
};
const RULES: { kind: Offer['kind']; pattern: RegExp; title: (m: RegExpMatchArray) => string }[] = [
  { kind: 'trial', pattern: new RegExp(`(\\d{1,3})[\\s-]+(${UNIT})[\\s-]+(?:free[\\s-]+)?trial`, 'gi'), title: (m) => `${m[1]}-${m[2].toLowerCase().replace(/s$/, '')} free trial` },
  { kind: 'trial', pattern: new RegExp(`\\b${N}[\\s-](?:extra |full )?(${UNIT}) (?:of [\\w+ ]{2,28} )?(?:for |completely |absolutely )?(?:free|at no cost|on us)\\b(?! (?:trial|plan|tier|version|users?|accounts?))`, 'gi'), title: (m) => free(m[1], m[2]) },
  { kind: 'trial', pattern: new RegExp(`(?:free|try (?:it |us )?(?:for )?free) for (?:the first |up to )?${N} (${UNIT})`, 'gi'), title: (m) => free(m[1], m[2]) },
  { kind: 'trial', pattern: new RegExp(`\\b${N} free (${UNIT})`, 'gi'), title: (m) => free(m[1], m[2]) },
  { kind: 'trial', pattern: /\bfree (month|year|week)\b/gi, title: (m) => free('1', m[1]) },
  { kind: 'trial', pattern: /(?:try |get )?(\d{1,2}) months (?:of [\w ]{3,30} )?for (?:just |only )?([€$£₹₱]\s?\d+(?:[.,]\d{2})?)/gi, title: (m) => (/^\D*0+(?:[.,]0+)?$/.test(m[2]) ? free(m[1], 'months') : `${m[1]} months for ${m[2]}`) },
  { kind: 'trial', pattern: /first (month|week|year) (?:is )?(?:free|on us)/gi, title: (m) => free('1', m[1]) },
  { kind: 'trial', pattern: /(\d{1,2}|een|één|twee|drie) (dagen|weken|maanden|maand|week) gratis|gratis (?:proefperiode|probemonat|testen)/gi, title: (m) => (m[1] ? free(m[1], { dagen: 'day', weken: 'week', maanden: 'month', maand: 'month', week: 'week' }[m[2].toLowerCase()]!) : 'Free trial') },
  { kind: 'trial', pattern: /(?:start|get|claim|begin) (?:your |a |my )?free trial/gi, title: () => 'Free trial' },
  { kind: 'student', pattern: /(\d{1,2})\s?% (?:off )?(?:for |with )?(?:a )?student|student (?:discount|pricing|plan|offer)s?/gi, title: (m) => (m[1] ? `${m[1]}% off for students` : 'Student price') },
  { kind: 'yearly', pattern: /(?:save|get|bespaar) (?:up to )?(\d{1,2})\s?% (?:off )?(?:with |on |when |by |if )?(?:you )?(?:pay(?:ing)? |bill(?:ed|ing)? )?(?:an? |the )?(?:annual|yearly|per year|jaarlijks)/gi, title: (m) => `${m[1]}% off when you pay yearly` },
  { kind: 'refund', pattern: /(\d{1,3})[\s-]day money[\s-]back/gi, title: (m) => `${m[1]}-day money-back guarantee` },
  { kind: 'free-plan', pattern: /(?:free (?:forever|plan|tier)|forever free)\b/gi, title: () => 'Free plan' },
  { kind: 'sale', pattern: /(?:save|get|up to|tot)\s+(?:up to\s+)?(\d{2})\s?%(?:\s+(?:off|korting|discount))/gi, title: (m) => `Up to ${m[1]}% off` },
];
/** "1-month free trial" and "1 month of Plus free" are the same offer. */
const lengthOf = (o: Offer) => (/\d to \d/.test(o.title) ? undefined : /^(\d+)[\s-](day|week|month|year)s?\b.*\bfree\b/i.exec(o.title.replace(/^12 months/i, '1 year'))?.slice(1).join(' ').toLowerCase());
const keyOf = (o: Offer) => `${o.kind}|${(o.kind === 'trial' && lengthOf(o)) || o.title.toLowerCase()}|${o.who ? audienceOf(o.who) ?? o.who : ''}`;

/** brand: when given, the sentence has to be about it, because sites also advertise their own free trials. */
const PRODUCTS = /\b(Google AI|Gemini|ChatGPT|Claude|Perplexity|Copilot|Grok|Spotify|Netflix|YouTube|Apple Music|Disney|Canva|NordVPN|Surfshark|ExpressVPN|Game Pass|Discord|Duolingo|LinkedIn)\b/i;
export function offersInText(text: string, url: string, official: boolean, brand = ''): Offer[] {
  const out = new Map<string, Offer>();
  const site = plain(siteOf(new URL(url).hostname).split('.')[0]), thisYear = new Date().getFullYear();
  for (const rule of RULES) for (const m of text.matchAll(rule.pattern)) {
    const before = text.slice(Math.max(0, m.index - 40), m.index);
    if (/\b(no|not|without|never|doesn'?t (?:offer|have)|isn'?t|ended|geen|discontinued)\b[^.]{0,30}$/i.test(before)) continue;
    const around = text.slice(Math.max(0, m.index - 70), m.index + m[0].length + 90);
    const from = Math.max(0, Math.max(...['. ', '! ', '? ', ' | '].map((s) => text.lastIndexOf(s, m.index))));
    const end = m.index + m[0].length, rest = text.slice(end, end + 260), stop = rest.search(/[.!?]\s[^.!?]*[.!?](?:\s|$)/);
    const start = Math.max(from, m.index - 200), sentence = text.slice(start, end) + rest.slice(0, Math.max(0, /[.!?|](?:\s|$)/.exec(rest)?.index ?? 100));
    const context = text.slice(start, end) + (stop < 0 ? rest.slice(0, 160) : rest.slice(0, stop + 1 + (/[.!?](?:\s|$)/.exec(rest.slice(stop + 1))?.index ?? 0)));
    if (m[1] === '0' || /\b(?:would|used to|no (?:standing|public|official|guaranteed)|there(?:'s| is) no|fake|scam)\b/i.test(sentence)) continue;
    const years = [...sentence.matchAll(/\b20[12]\d\b/g)].map((y) => Number(y[0]));
    if (years.length && Math.max(...years) < thisYear) continue;
    if (!official && brand) {
      const nearby = plain(text.slice(Math.max(0, m.index - 220), end + 160));
      if (!nearby.includes(plain(brand)) || (site.length > 4 && site !== plain(brand) && plain(sentence).includes(site))) continue;
    }
    const about = PRODUCTS.exec(text.slice(end, end + 45).split(/[.!?;,]/)[0])?.[1];
    if (brand && about && !plain(about).includes(plain(brand)) && !plain(brand).includes(plain(about))) continue;
    // Who gets it is in the same sentence. Conditions can also be in the next one.
    const next = audienceOf(context);
    const who = audienceOf(sentence) ?? (next && /accounts|New|Past/.test(next) ? next : undefined);
    let { kind } = rule, title = rule.title(m);
    if (kind === 'trial') {
      if (/money[\s-]back|risk[\s-]free|refund|geld[\s-]terug/i.test(sentence)) continue;
      // "70% off + 3 months free" is a bonus with a paid plan, not a trial.
      if (/(?:\+|\bplus|\bextra|\bbonus|\band(?: get)?|% off[^.]{0,40})\s*(?:an? )?(?:extra |additional )?$/i.test(before) || /^[^.]{0,30}\bextra\b/i.test(m[0])) {
        const length = /^(\d+) (\w+) free$/.exec(title);
        if (!length) continue;
        kind = 'sale'; title = `${length[1]} extra ${length[2]} when you buy a plan`;
      }
    }
    const offer: Offer = { kind, title, text: around.replace(/^\S*\s/, '').replace(/\s\S*$/, '').trim(), url, official, who: ['trial', 'sale'].includes(rule.kind) ? who : undefined, ...(isOver(context) ? { over: true } : {}) };
    const old = out.get(keyOf(offer));
    if (!old || (offer.over && !old.over)) out.set(keyOf(offer), offer);
  }
  const found = [...out.values()];
  // "Free trial" adds nothing next to "7-day free trial".
  return found.filter((o) => (o.title !== 'Free trial' || !found.some((x) => x.kind === 'trial' && x !== o)) && (o.who || !found.some((x) => x !== o && x.who && x.kind === o.kind && x.title === o.title)));
}

/** Links on the shop's own domain that carry an offer, like chatgpt.com/?promo_campaign=... */
export function claimLinks(html: string, domain: string): string[] {
  const out = new Set<string>();
  for (const m of html.replaceAll('&amp;', '&').matchAll(/https:\/\/[^\s"'<>`\\)]+/g)) {
    if (!URL.canParse(m[0])) continue;
    const url = new URL(m[0]);
    if ((url.hostname === domain || url.hostname.endsWith('.' + domain)) && /(?:promo|campaign|trial|offer|coupon|redeem)[\w-]*=[\w-]*[a-z]/i.test(url.search) && !/utm_campaign/i.test(url.search)) out.add(url.href);
  }
  return [...out];
}

/** Everything on one page: running text, tables of "offer, who, what", and the shop's own offer links. */
export function offersInPage(html: string, url: string, official: boolean, domain: string, brand = ''): Offer[] {
  const $ = cheerio.load(html);
  const out: Offer[] = [];
  const claims = claimLinks(html, domain);
  const dates = [...html.matchAll(/(?:article:(?:published|modified)_time"\s+content=|"date(?:Published|Modified)"\s*:\s*)"([^"]{8,40})"/g)].map((m) => Date.parse(m[1])).filter(Number.isFinite);
  const old = dates.length > 0 && Date.now() - Math.max(...dates) > 240 * 86_400_000;
  for (const table of $('table').toArray()) {
    const rows = $(table).find('tr').toArray().map((r) => $(r).find('th, td').toArray().map((c) => $(c).text().replace(/\s+/g, ' ').trim()));
    const whoAt = rows[0]?.findIndex((h) => /\bwho\b|qualif|eligib|voor wie|\bfor whom/i.test(h)) ?? -1;
    if (whoAt < 0) continue;
    for (const [i, row] of rows.entries()) {
      const line = row.join('. ');
      if (!i || !row[whoAt]) continue;
      const over = isOver(line) || row.some((c) => /^(?:ended|closed|expired)\b/i.test(c));
      const best = offersInText(row.filter((_, at) => at !== whoAt).join('. '), url, official).find((o) => o.kind === 'trial' && o.title !== 'Free trial');
      const own = claimLinks($.html($(table).find('tr').eq(i)), domain)[0];
      if (best) out.push({ ...best, text: row[0].slice(0, 120), who: audienceOf(line) ?? row[whoAt].slice(0, 90), claim: own, ...(over ? { over } : {}) });
    }
  }
  $('table').remove();
  out.push(...offersInText(visibleText($), url, official, brand));
  // With a single offer link on the page there is no doubt which offer it belongs to.
  if (claims.length === 1) for (const o of out) if (o.kind === 'trial' && o.who === 'Only some accounts') o.claim ??= claims[0];
  if (old) for (const o of out) if (o.kind === 'trial' || o.kind === 'sale') o.over = true;
  return out;
}

/** Pages with a fixed address that keep track of free trials per service. */
const trackers = (domain: string) => {
  const n = domain.split('.')[0];
  return [`https://www.dealnews.com/features/${n}/free-trial/`, `https://costgoat.com/deals/${domain}`, `https://devdeals.dev/${n}/promo-code`, `https://aibusinessweekly.net/p/${n}-free-trial`, `https://whizi.io/resources/${n}-free-trial/`];
};

const RANK: Record<Offer['kind'], number> = { trial: 0, sale: 1, student: 2, yearly: 3, 'free-plan': 4, refund: 5 };

export async function findTrials(target: Target, home: string, signal: AbortSignal, report: { progress(p: Partial<SourceStatus>): void; offers(list: Offer[]): void }) {
  const all = new Map<string, Offer & { ended?: number }>();
  const add = (list: Offer[]) => {
    for (const o of list) {
      const key = keyOf(o), old = all.get(key), site = siteOf(new URL(o.url).hostname);
      const sites = [...new Set([...(old?.sites ?? []), site])];
      const ended = (old?.ended ?? 0) + (o.over ? 1 : 0);
      const best = !old || (old.over && !o.over) || (o.official && !old.official) || (o.reported && !old.reported) ? o : old;
      all.set(key, { ...best, sites, claim: best.claim ?? old?.claim ?? o.claim, ended });
    }
    const sorted = [...all.values()].sort((a, b) => RANK[a.kind] - RANK[b.kind] || Number(b.official || Boolean(b.reported)) - Number(a.official || Boolean(a.reported)) || b.sites!.length - a.sites!.length);
    // One stray "up to 40% off" on an unknown site says nothing.
    const good = sorted.filter((o) => o.reported || (!o.over && (o.official || (o.ended! * 3 < o.sites!.length && (o.sites!.length > 1 || (o.kind === 'trial' && o.who) || o.kind === 'student')))));
    const covered = (o: Offer) => !o.reported && good.some((x) => x !== o && x.kind === o.kind && (!o.official || (x.official && !o.who && x.who)) && (
      // Said without conditions somewhere, but other pages know who it is for. Or a partner deal that is already listed in full.
      (!o.who && x.who && lengthOf(o) && lengthOf(x) === lengthOf(o)) || (x.reported && o.who?.endsWith(' customers') && x.who === o.who) || (o.title === 'Free trial') ||
      // One page linking a well-known offer to a group nobody else mentions is a misreading.
      (o.sites!.length === 1 && /Students|Teachers|Veterans|Care/.test(o.who ?? '') && (x.reported || x.sites!.length > 2) && lengthOf(x) === lengthOf(o))));
    const shown = good.filter((o) => !covered(o)).slice(0, 24).map(({ ended, over, ...o }) => o);
    report.offers(shown);
    report.progress({ found: shown.length });
  };
  const market = isMarketplace(target.host), shop = market && !target.appStoreId;
  const own = (url: string) => siteOf(new URL(url).hostname) === target.domain;
  add(await reportedOffers(target.domain));
  if (target.html && !market) add(offersInPage(target.html, target.finalUrl, true, target.domain));

  const base = `https://${target.host}`, year = new Date().getFullYear(), month = new Date().toLocaleString('en', { month: 'long', year: 'numeric' });
  const ownPages = market || target.blocked ? [] : ['/pricing', '/plans', '/premium', '/free-trial', '/offers', '/promotions', '/students', '/student', '/education', '/deals'].map((p) => base + p);
  if (target.appStoreId) ownPages.push(`https://apps.apple.com/us/app/id${target.appStoreId}`);
  const name = target.brand;
  const queries = shop ? [] : [`${name} free month offer only some accounts eligible ${month}`, `${name} free trial new customers ${month}`, `${name} promotions eligibility help center`,
    `${name} free months with bank card OR mobile plan partner ${year}`, `${name} returning subscribers come back offer ${year}`];

  let checked = 0, blocked = 0, total = 0, message: string | undefined;
  const show = () => { if (!signal.aborted) report.progress({ checked, total, blocked, message }); };
  const seen = new Set<string>(), snippets = new Map<string, Offer[]>();
  const read = async (urls: string[], workers: number) => {
    const fresh = urls.filter((u) => !seen.has(u) && seen.add(u));
    total += fresh.length; show();
    await pool(fresh, workers, signal, async (url) => {
      try {
        const result = await memo(`trial6:${target.domain}:${url}`, 12, async () => {
          const page = await get(url, { signal });
          if (page.blocked) throw new Error('blocked');
          if (page.status !== 200) return [];
          // Another site has to be about this product. Many sites also answer an unknown address with their home page.
          const title = cheerio.load(page.text)('title').first().text();
          return own(page.url) || plain(title).includes(plain(name)) || url.includes('apps.apple.com') ? offersInPage(page.text, page.url, own(page.url) || url.includes('apps.apple.com'), target.domain, name) : [];
        });
        add(result);
      } catch { if (!signal.aborted) { blocked++; add(snippets.get(url) ?? []); } }
      checked++; show();
    });
  };
  await Promise.all([
    read([...ownPages, ...(shop ? [] : trackers(target.domain))], 5),
    (async () => {
      const jobs: Promise<void>[] = [];
      for (const q of queries) {
        try {
          const hits = (await search(q, home, signal, target.search)).filter((h) => plain(h.title + h.url).includes(plain(name)));
          for (const h of hits) snippets.set(h.url, offersInText(`${h.title}. ${h.snippet}`, h.url, own(h.url), name));
          jobs.push(read(hits.slice(0, 8).map((h) => h.url).filter((u) => !/youtube\.com|tiktok\.com|facebook\.com|instagram\.com|reddit\.com/.test(u)), 4));
        } catch (err) { message = (err as Error).message; show(); break; }
      }
      await Promise.all(jobs);
    })(),
  ]);
}
