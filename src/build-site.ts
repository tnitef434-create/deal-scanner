import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { config, ROOT } from './config.ts';
import { countryList } from './core/countries.ts';
import { loadRates } from './core/money.ts';
import type { Emit, Lead, Offer, PriceRow, SourceStatus, Voucher } from './core/types.ts';
import { loadFeeds } from './offers/feed.ts';
import { scan } from './scan.ts';

/**
 * Builds the version for GitHub Pages, which can only serve files. It scans
 * everything in catalog.json and writes the results next to the normal page.
 */
interface Saved { target: any; prices: PriceRow[]; sources: SourceStatus[]; vouchers: Voucher[]; offers: Offer[]; leads: Lead[]; at: number }
interface Entry { id: string; url: string; title?: string; /** Any page of this site means the same product. */ service?: boolean }

const OUT = ROOT + 'dist/';
const LIVE_SITE = process.env.SITE_URL ?? '';
const only = process.argv.slice(2);
const catalog = (JSON.parse(await readFile(ROOT + 'catalog.json', 'utf8')) as Entry[]).filter((e) => !only.length || only.includes(e.id));

await cp(ROOT + 'public', OUT, { recursive: true });
await mkdir(OUT + 'data', { recursive: true });

async function scanOne(entry: Entry, search: boolean): Promise<Saved | null> {
  const result: Saved = { target: null, prices: [], sources: [], vouchers: [], offers: [], leads: [], at: Date.now() };
  const prices = new Map<string, PriceRow>(), sources = new Map<string, SourceStatus>();
  const emit: Emit = (event, data: any) => {
    if (event === 'target') result.target = data;
    else if (event === 'price') prices.set([data.source, data.itemKey, data.country].join('|'), data);
    else if (event === 'source') sources.set(data.id, { ...data });
    else if (event === 'vouchers' || event === 'offers' || event === 'leads') (result as any)[event] = data;
  };
  await scan({ input: entry.url, home: config.home, scope: 'main', signal: AbortSignal.timeout(6 * 60_000), emit, search });
  if (result.target && entry.title) result.target.title = entry.title;
  for (const list of [result.vouchers, result.offers, result.leads]) for (const x of list) x.seen = result.at;
  return { ...result, prices: [...prices.values()], sources: [...sources.values()] };
}

/** Web search takes turns, a few products per run, so the free search engine is not flooded. */
const TURNS = config.braveKey ? 1 : 4;
const turn = Math.floor(Date.now() / (12 * 3_600_000)) % TURNS;
const KEEP = 14 * 86_400_000;

/** What an earlier search found stays for two weeks, unless this run searched the web and no longer finds it. */
function keepFinds(fresh: Saved, old: Saved | null) {
  const paused = (id: string) => Boolean(fresh.sources.find((s) => s.id === id)?.message);
  const merge = <T extends { seen?: number }>(now: T[], before: T[] = [], id: string, key: (x: T) => string) => {
    if (!paused(id)) return now;
    const have = new Set(now.map(key));
    return [...now, ...before.filter((x) => x.seen && x.seen > Date.now() - KEEP && !have.has(key(x)))];
  };
  fresh.vouchers = merge(fresh.vouchers, old?.vouchers, 'vouchers', (v) => v.code.toUpperCase()).sort((a, b) => b.score - a.score).slice(0, 40);
  // Reports are read again every time, so one that was taken back disappears at once.
  fresh.offers = merge(fresh.offers, old?.offers.filter((o) => !o.reported), 'trials', (o) => [o.kind, o.title, o.who].join('|')).slice(0, 30);
  fresh.leads = merge(fresh.leads, old?.leads, 'vouchers', (l) => l.url + l.title).slice(0, 40);
}

const countriesIn = (s: Saved | null) => new Set(s?.prices.map((p) => p.country)).size;
async function previous(id: string): Promise<Saved | null> {
  if (!LIVE_SITE) return null;
  const res = await fetch(`${LIVE_SITE}data/${id}.json`).catch(() => null);
  return res?.ok ? ((await res.json()) as Saved) : null;
}

const products: object[] = [];
const queue = catalog.entries();
await Promise.all(Array.from({ length: 4 }, async () => {
  for (const [index, entry] of queue) {
    let saved = await scanOne(entry, index % TURNS === turn || only.length > 0).catch((err) => { console.error(entry.id, String(err)); return null; });
    const old = await previous(entry.id);
    // A store that refuses us today should not wipe out yesterday's prices.
    const hasHome = (s: Saved | null) => Boolean(s?.prices.some((p) => p.country === config.home));
    const kept = old !== null && (countriesIn(saved) < countriesIn(old) / 2 || (hasHome(old) && !hasHome(saved)));
    if (saved?.target) keepFinds(saved, old);
    // Old prices, but today's codes and offers.
    if (kept) saved = { ...old, vouchers: saved?.vouchers ?? old.vouchers, offers: saved?.offers ?? old.offers, leads: saved?.leads ?? old.leads };
    if (!saved?.target || countriesIn(saved) < 2) { console.log(`${entry.id}: left out, ${countriesIn(saved)} countries`); continue; }
    await writeFile(`${OUT}data/${entry.id}.json`, JSON.stringify(saved));
    const sources = new Set(saved.prices.map((p) => p.source));
    products[index] = { id: entry.id, title: saved.target.title, brand: saved.target.brand, domain: saved.target.domain, url: entry.url, isApp: entry.service ?? sources.has('appstore') };
    const first = saved.prices[0].itemKey, rows = saved.prices.filter((p) => p.itemKey === first).sort((a, b) => a.converted! - b.converted!);
    console.log(`${entry.id}: ${countriesIn(saved)} countries${kept ? ' (kept from last time)' : ''}, ${saved.target.title}, ${rows[0].item}: ${rows[0].country} ${rows[0].converted!.toFixed(2)}, home ${rows.find((r) => r.country === config.home)?.converted?.toFixed(2)}; ${saved.vouchers.length} codes, ${saved.leads.filter((l) => l.code).length} to open, ${saved.offers.length} offers${index % TURNS === turn ? ', searched' : ''}`);
  }
}));

const list = products.filter(Boolean);
if (!only.length && list.length < catalog.length / 3) throw new Error(`Only ${list.length} of ${catalog.length} products worked, so the site is not replaced.`);
await writeFile(OUT + 'data/feed.json', JSON.stringify(await loadFeeds()));
await writeFile(OUT + 'data/site.json', JSON.stringify({
  products: list, countries: countryList(), rates: await loadRates(), at: Date.now(), live: process.env.LIVE_URL || null, repo: process.env.REPO_URL || null,
}));
console.log(`Built ${list.length} products.`);
process.exit(0);
