import { lookup } from 'node:dns';
import { BlockList, isIP } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { Agent, ProxyAgent, fetch, type Dispatcher } from 'undici';
import { config } from '../config.ts';

/**
 * The only door to the internet. It names itself honestly, follows robots.txt,
 * spaces out requests per site, and never connects to private addresses
 * (the address comes from whoever uses the page).
 */

const privateNets = new BlockList();
for (const [net, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 3]] as const) privateNets.addSubnet(net, bits, 'ipv4');
for (const [net, bits] of [['::', 128], ['::1', 128], ['64:ff9b::', 96], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8]] as const) privateNets.addSubnet(net, bits, 'ipv6');

export function isPrivateAddress(ip: string): boolean {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip)?.[1];
  if (mapped) return privateNets.check(mapped, 'ipv4');
  if (/^::ffff:/i.test(ip)) return true;
  return privateNets.check(ip, isIP(ip) === 6 ? 'ipv6' : 'ipv4');
}

export class ForbiddenUrl extends Error {}

export function assertPublicUrl(raw: string): URL {
  const url = new URL(raw);
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (!/^https?:$/.test(url.protocol)) throw new ForbiddenUrl('Only web links work here.');
  if (url.port && !['80', '443'].includes(url.port)) throw new ForbiddenUrl('Links with a custom port are not allowed.');
  if (isIP(host) ? isPrivateAddress(host) : !host.includes('.') || /\.(local|localhost|internal|home|lan)$/i.test(host)) {
    throw new ForbiddenUrl('That link points inside a private network.');
  }
  return url;
}

/** Checked at connect time too, so a name cannot switch to a private address after the check. */
const safeLookup = (host: string, options: object, done: (err: Error | null, address: any, family?: number) => void) =>
  lookup(host, { ...options, all: true }, (err, list) => {
    if (err) return done(err, '');
    if (list.some((a) => isPrivateAddress(a.address))) return done(new ForbiddenUrl('That link points inside a private network.'), '');
    if ((options as { all?: boolean }).all) done(null, list);
    else done(null, list[0].address, list[0].family);
  });

const direct = new Agent({ connect: { lookup: safeLookup as never, timeout: 10_000 }, bodyTimeout: 15_000, headersTimeout: 20_000 });
const proxies = new Map<string, ProxyAgent>();
function dispatcherFor(country?: string): Dispatcher {
  if (!country || !config.proxyTemplate) return direct;
  let agent = proxies.get(country);
  if (!agent) proxies.set(country, agent = new ProxyAgent(config.proxyTemplate.replaceAll('{country}', country.toLowerCase())));
  return agent;
}

// ---- one queue per site -------------------------------------------------

const PACE: Record<string, { gap: number; parallel: number }> = {
  'apps.apple.com': { gap: config.applePace, parallel: 5 },
  'store.steampowered.com': { gap: 350, parallel: 3 },
  'html.duckduckgo.com': { gap: 4000, parallel: 1 },
  'itunes.apple.com': { gap: 400, parallel: 2 },
};
const DEFAULT_PACE = { gap: 250, parallel: 3 };

class SiteQueue {
  active = 0;
  nextStart = 0;
  waiting: (() => void)[] = [];
  pace: { gap: number; parallel: number };
  constructor(host: string) { this.pace = PACE[host] ?? DEFAULT_PACE; }
  async run<T>(work: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    if (this.active >= this.pace.parallel) await new Promise<void>((go) => this.waiting.push(go));
    else this.active++;
    try {
      for (let wait; (wait = this.nextStart - Date.now()) > 0;) await sleep(wait, undefined, { signal });
      signal?.throwIfAborted();
      this.nextStart = Date.now() + this.pace.gap;
      return await work();
    } finally {
      const next = this.waiting.shift();
      if (next) next(); else this.active--;
    }
  }
  pause(ms: number) { this.nextStart = Math.max(this.nextStart, Date.now() + ms); }
}
const queues = new Map<string, SiteQueue>();
const queueFor = (host: string) => queues.get(host) ?? queues.set(host, new SiteQueue(host)).get(host)!;

// ---- robots.txt ---------------------------------------------------------

interface Rule { allow: boolean; pattern: string }

export function parseRobots(text: string, agent = 'dealscanner'): Rule[] {
  const groups: { agents: string[]; rules: Rule[] }[] = [];
  let open = false;
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*([a-z-]+)\s*:\s*([^#]*)/i.exec(line);
    if (!m) continue;
    const key = m[1].toLowerCase(), value = m[2].trim();
    if (key === 'user-agent') {
      if (!open) groups.push({ agents: [], rules: [] });
      groups.at(-1)!.agents.push(value.toLowerCase());
      open = true;
    } else if (key === 'allow' || key === 'disallow') {
      open = false;
      if (value && groups.length) groups.at(-1)!.rules.push({ allow: key === 'allow', pattern: value });
    }
  }
  const mine = groups.filter((g) => g.agents.some((a) => a !== '*' && agent.includes(a)));
  return (mine.length ? mine : groups.filter((g) => g.agents.includes('*'))).flatMap((g) => g.rules);
}

export function robotsAllows(rules: Rule[], path: string): boolean {
  let best: Rule | undefined;
  for (const rule of rules) {
    const source = rule.pattern.replace(/[.+?^{}()|[\]\\]/g, '\\$&').replace(/\*+/g, '.*').replace(/\$(?!$)/g, '\\$');
    if (!new RegExp('^' + source).test(path)) continue;
    if (!best || rule.pattern.length > best.pattern.length || (rule.pattern.length === best.pattern.length && rule.allow)) best = rule;
  }
  return best?.allow ?? true;
}

const robots = new Map<string, { rules: Promise<Rule[]>; at: number }>();
function robotsFor(origin: string): Promise<Rule[]> {
  const known = robots.get(origin);
  if (known && Date.now() - known.at < 6 * 3_600_000) return known.rules;
  const rules = request(origin + '/robots.txt', {}, 200_000).then((r) => (r.status === 200 ? parseRobots(r.text) : []), () => []);
  robots.set(origin, { rules, at: Date.now() });
  return rules;
}

// ---- requests -----------------------------------------------------------

export interface GetOptions { language?: string; country?: string; headers?: Record<string, string>; signal?: AbortSignal; api?: boolean }
export interface Page { status: number; url: string; text: string; blocked: boolean; reason?: string }

const CHALLENGE = /<title>\s*(just a moment|verifying your connection|attention required|access denied|are you a robot|robot check|human verification|pardon our interruption)/i;

async function request(raw: string, options: GetOptions, limit = 6_000_000): Promise<{ status: number; url: string; text: string; retryAfter: number }> {
  let url = assertPublicUrl(raw);
  const signal = AbortSignal.any([AbortSignal.timeout(25_000), ...(options.signal ? [options.signal] : [])]);
  for (let hop = 0; hop < 8; hop++) {
    const res = await fetch(url, {
      redirect: 'manual', signal, dispatcher: dispatcherFor(options.country),
      headers: {
        'user-agent': config.userAgent,
        accept: 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8',
        'accept-language': options.language ? `${options.language},en;q=0.5` : 'en',
        ...options.headers,
      },
    });
    const next = res.headers.get('location');
    if (res.status >= 300 && res.status < 400 && next) {
      await res.body?.cancel();
      const from = url;
      url = assertPublicUrl(new URL(next, url).href);
      if (options.headers && url.origin !== from.origin) options = { ...options, headers: undefined };
      continue;
    }
    const charset = /charset=["']?([\w-]+)/i.exec(res.headers.get('content-type') ?? '')?.[1] ?? 'utf-8';
    let decoder: TextDecoder;
    try { decoder = new TextDecoder(charset); } catch { decoder = new TextDecoder(); }
    let text = '';
    if (res.body) for await (const chunk of res.body) {
      text += decoder.decode(chunk as Uint8Array, { stream: true });
      if (text.length > limit) break;
    }
    return { status: res.status, url: url.href, text, retryAfter: Number(res.headers.get('retry-after')) || 0 };
  }
  throw new Error('Too many redirects');
}

export async function get(raw: string, options: GetOptions = {}): Promise<Page> {
  const url = assertPublicUrl(raw);
  if (!options.api && !robotsAllows(await robotsFor(url.origin), url.pathname + url.search)) {
    return { status: 0, url: raw, text: '', blocked: true, reason: 'the site asks scanners not to open this page' };
  }
  const queue = queueFor(url.host);
  for (let attempt = 0; ; attempt++) {
    let res;
    try {
      res = await queue.run(() => request(raw, options), options.signal);
    } catch (err) {
      if (attempt >= 1 || options.signal?.aborted || err instanceof ForbiddenUrl) throw err;
      continue;
    }
    if ((res.status === 429 || res.status >= 502) && attempt < 3) {
      if (res.retryAfter > 15) return { ...res, blocked: true, reason: 'the site asked us to slow down' };
      queue.pause(Math.max(res.retryAfter * 1000, 2500 * 2 ** attempt));
      continue;
    }
    const blocked = [401, 403, 429, 503].includes(res.status) || CHALLENGE.test(res.text.slice(0, 5000));
    return { ...res, blocked, reason: blocked ? 'the site refuses automated visits' : undefined };
  }
}

export class HttpError extends Error {
  status: number;
  constructor(host: string, status: number) { super(`${host} answered ${status}`); this.status = status; }
}

export async function getJson<T = any>(url: string, options: GetOptions = {}): Promise<T> {
  const page = await get(url, { api: true, ...options });
  if (page.status !== 200) throw new HttpError(new URL(url).host, page.status);
  return JSON.parse(page.text) as T;
}

/** Runs work over a list with a fixed number of workers. Pacing itself happens per site. */
export async function pool<T>(items: T[], size: number, signal: AbortSignal, work: (item: T) => Promise<void>) {
  const queue = items.values();
  await Promise.all(Array.from({ length: size }, async () => {
    for (const item of queue) { if (signal.aborted) return; await work(item); }
  }));
}
