import * as cheerio from 'cheerio';
import { memo } from './db.ts';
import { ForbiddenUrl, assertPublicUrl, get, getJson } from './http.ts';
import type { Target } from './types.ts';
import { jsonLd } from '../prices/extract.ts';
import { search } from '../offers/search.ts';

export const plain = (s = '') => s.toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}]/gu, '');

export function siteOf(host: string): string {
  return /([^.]+\.(?:(?:co|com|net|org|gov|ac)\.[a-z]{2}|[a-z\d-]+))$/i.exec(host.toLowerCase())?.[1] ?? host.toLowerCase();
}
const MARKET = /(^|\.)(amazon\.[a-z.]+|ebay\.[a-z.]+|steampowered\.com|gog\.com|playstation\.com|xbox\.com|apps\.apple\.com|play\.google\.com|aliexpress\.com|etsy\.com)$/;
export const isMarketplace = (host: string) => MARKET.test(host);

/** Steam hides some games behind an age question, but the address still has the name: /app/1245620/ELDEN_RING/ */
export const steamName = (url: string) => decodeURIComponent(/steampowered\.com\/app\/\d+\/([^/?#]+)/.exec(url)?.[1] ?? '').replace(/_+/g, ' ').trim();

interface AppHit { trackName: string; trackId: number; sellerUrl?: string; bundleId: string; artistName: string }

/** Finds the App Store app that belongs to a site, and refuses lookalikes. */
export function pickApp(hits: AppHit[], brand: string, domain: string): AppHit | undefined {
  const wanted = plain(brand);
  const label = plain(domain.split('.')[0]);
  const scored = hits.map((h) => {
    const name = plain(h.trackName), lead = plain(h.trackName.split(/[:\-–—|]/)[0]), bundle = plain(h.bundleId);
    let seller = '';
    try { seller = siteOf(new URL(h.sellerUrl ?? '').hostname); } catch { /* no seller site */ }
    const owned = seller === domain || h.bundleId.toLowerCase().split('.').reverse().join('.').endsWith(domain);
    const named = lead === wanted || lead === label ? 2 : name.startsWith(wanted) || name.startsWith(label) ? 1 : 0;
    const maker = bundle.includes(label) || bundle.includes(wanted) || plain(h.artistName).startsWith(wanted);
    return { h, score: named && (owned || maker) ? named * 2 + (owned ? 1 : 0) + (maker ? 1 : 0) : 0 };
  });
  const best = scored.filter((s) => s.score >= 3).sort((a, b) => b.score - a.score)[0]?.h;
  // "ChatGPT" is made by "OpenAI": nothing links the two names, but it is Apple's first answer for exactly that name.
  return best ?? (hits[0] && plain(hits[0].trackName) === label ? hits[0] : undefined);
}

async function findApp(brand: string, domain: string, home: string, signal: AbortSignal): Promise<{ id: string; name: string } | undefined> {
  const hits = await memo(`app:${plain(brand)}:${home}`, 48, async () =>
    (await getJson(`https://itunes.apple.com/search?entity=software&limit=10&country=${home}&term=${encodeURIComponent(brand)}`, { signal })).results
      .map(({ trackName, trackId, sellerUrl, bundleId, artistName }: AppHit) => ({ trackName, trackId, sellerUrl, bundleId, artistName })) as AppHit[]);
  const app = pickApp(hits, brand, domain);
  return app && { id: String(app.trackId), name: app.trackName.split(/[:\-–—|]/)[0].trim() };
}

/** Turns what somebody typed into a web address. "grok" becomes the site that search says it is. */
async function toUrl(input: string, home: string, signal: AbortSignal): Promise<string> {
  const raw = input.trim();
  if (/^https?:\/\//i.test(raw)) return raw;
  if (/^[^\s/]+\.[a-z]{2,}(\/\S*)?$/i.test(raw)) return 'https://' + raw;
  if (/^[a-z][a-z\d+.-]*:/i.test(raw)) throw new Error('Only web links work here.');
  const hits = await search(`${raw} official site`, home, signal);
  const word = plain(raw.split(/\s+/)[0]);
  const best = hits.find((h) => plain(siteOf(new URL(h.url).hostname).split('.')[0]) === plain(raw)) ?? hits.find((h) => plain(new URL(h.url).hostname).includes(word)) ?? hits[0];
  if (!best) throw new Error(`Nothing found for “${raw}”. Paste the link of the page instead.`);
  return best.url;
}

export async function identify(input: string, home: string, signal: AbortSignal): Promise<Target> {
  const url = assertPublicUrl(await toUrl(input, home, signal)).href;
  let page;
  try {
    page = await get(url, { signal });
  } catch (err) {
    const code = (err as any)?.cause?.code ?? (err as any)?.code;
    if (code === 'ENOTFOUND') throw new Error(`There is no website at ${new URL(url).hostname}. Check the link for typos.`);
    if (err instanceof ForbiddenUrl || err instanceof Error && err.cause instanceof ForbiddenUrl || signal.aborted) throw err;
    page = { status: 0, url, text: '', blocked: true, reason: 'the site did not answer' };
  }
  const $ = cheerio.load(page.blocked ? '' : page.text);
  const finalUrl = page.blocked ? url : page.url;
  const host = new URL(finalUrl).hostname.replace(/^www\./, '');
  const domain = siteOf(host);
  const label = domain.split('.')[0];
  const meta = (name: string) => $(`meta[property="${name}"], meta[name="${name}"]`).attr('content')?.trim();
  const nodes = jsonLd($);
  const product = nodes.find((n) => [n['@type']].flat().some((t: string) => /^(Product|ProductGroup|SoftwareApplication|MobileApplication)$/.test(t)) && typeof n.name === 'string');

  const siteName = meta('og:site_name');
  let brand = siteName && siteName.length < 30 && (plain(siteName).includes(plain(label)) || plain(label).includes(plain(siteName))) ? siteName : label[0].toUpperCase() + label.slice(1);
  let title: string = product?.name || $('#productTitle').text().trim() || (isMarketplace(host) ? meta('og:title') : '') || steamName(url) || brand;
  title = title.replace(/^Save \d+% on /, '').replace(/ (on Steam|on the App Store|- Apps on Google Play)$/i, '').replace(/\s+/g, ' ').trim().slice(0, 140);

  let appStoreId = /apps\.apple\.com\/.*?\/id(\d+)/.exec(url)?.[1] ?? /apps\.apple\.com\/.*?\/id(\d+)/.exec(finalUrl)?.[1];
  const playId = /play\.google\.com\/store\/apps\/details\?.*?\bid=([\w.]+)/.exec(url)?.[1];
  const onAppShop = Boolean(appStoreId || playId);
  if (onAppShop) brand = title.split(/[:\-–—|]/)[0].trim() || brand;
  if (!appStoreId && (playId || (!isMarketplace(host) && product?.['@type'] !== 'Product'))) {
    appStoreId = /app-id=(\d+)/.exec(meta('apple-itunes-app') ?? '')?.[1];
    if (!appStoreId) {
      const linked = new Set([...page.text.matchAll(/apps\.apple\.com\/[^"'\s<>\\]*?\/id(\d+)/g)].map((m) => m[1]));
      if (linked.size === 1 && !page.blocked) appStoreId = [...linked][0];
    }
    if (!appStoreId) {
      const app = await findApp(brand, playId ? playId.split('.').slice(0, 2).reverse().join('.') : domain, home, signal).catch(() => undefined);
      appStoreId = app?.id;
      // The store knows how the name is really written: "NordVPN", not "Nordvpn".
      if (app && plain(app.name) === plain(brand)) { if (title === brand) title = app.name; brand = app.name; }
    }
  }
  return { input, url, finalUrl, host, domain, brand, title, blocked: page.blocked, blockReason: page.reason, html: page.blocked ? '' : page.text, appStoreId, playId };
}
