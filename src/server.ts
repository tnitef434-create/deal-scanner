import { readFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { config, ROOT } from './config.ts';
import { countryList, isCountry } from './core/countries.ts';
import { loadScan, recentScans, vote } from './core/db.ts';
import { Limiter } from './core/limits.ts';
import { loadFeeds } from './offers/feed.ts';
import { scan } from './scan.ts';

const FILES: Record<string, [string, string]> = {
  '/': ['index.html', 'text/html'], '/app.js': ['app.js', 'text/javascript'], '/style.css': ['style.css', 'text/css'], '/icon.svg': ['icon.svg', 'image/svg+xml'],
};
const json = (res: ServerResponse, data: unknown, status = 200) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(data));
let running = 0;

const HOUR = 3_600_000;
const limits = { visitor: new Limiter(12, HOUR), everyone: new Limiter(80, HOUR), votes: new Limiter(20, HOUR) };
/**
 * Behind a host's proxy the socket belongs to the proxy, so the address comes from
 * a header. A visitor could fake it elsewhere, which is what the shared limit is for.
 */
const visitorOf = (req: IncomingMessage) =>
  String(req.headers['cf-connecting-ip'] ?? req.headers['x-forwarded-for'] ?? req.socket.remoteAddress ?? '').split(',')[0].trim();

const server = createServer(async (req, res) => {
  try {
    // Only answer to our own address, so other websites cannot steer this server through the browser.
    const hostName = (req.headers.host ?? '').replace(/:\d+$/, '');
    if (!config.isPublic && !['localhost', '127.0.0.1', '[::1]'].includes(hostName)) return void res.writeHead(403).end();
    const url = new URL(req.url ?? '/', 'http://localhost');
    const file = FILES[url.pathname];
    if (file && req.method === 'GET') {
      const body = await readFile(`${ROOT}public/${file[0]}`);
      return void res.writeHead(200, {
        'content-type': `${file[1]}; charset=utf-8`, 'cache-control': 'no-cache',
        'content-security-policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'",
      }).end(body);
    }
    if (url.pathname === '/api/countries') {
      return json(res, countryList());
    }
    if (url.pathname === '/api/recent') return json(res, config.isPublic ? [] : recentScans());
    if (url.pathname === '/api/feed') return json(res, await loadFeeds());
    if (url.pathname.startsWith('/api/scans/')) {
      const found = loadScan(url.pathname.split('/')[3]);
      return found ? json(res, found) : json(res, { error: 'That scan is gone.' }, 404);
    }
    if (url.pathname === '/api/vote' && req.method === 'POST') {
      if (!/^application\/json/.test(req.headers['content-type'] ?? '')) return json(res, { error: 'Send JSON.' }, 415);
      let body = '';
      for await (const chunk of req) if ((body += chunk).length > 2000) return json(res, { error: 'Too long.' }, 413);
      const { domain, code, worked } = JSON.parse(body);
      if (typeof domain !== 'string' || typeof code !== 'string' || typeof worked !== 'boolean') return json(res, { error: 'Missing fields.' }, 400);
      if (config.isPublic && !limits.votes.take(visitorOf(req))) return json(res, { error: 'That is enough votes for now.' }, 429);
      vote(domain.slice(0, 100), code.slice(0, 40), worked);
      return json(res, { ok: true });
    }
    if (url.pathname === '/api/scan') {
      const input = (url.searchParams.get('q') ?? '').trim().slice(0, 2000);
      const home = (url.searchParams.get('home') ?? config.home).toUpperCase();
      if (!input || !isCountry(home)) return json(res, { error: 'Paste a link and choose a country.' }, 400);
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
      const stop = new AbortController();
      res.on('close', () => stop.abort());
      const emit = (event: string, data: unknown) => { if (!res.writableEnded && !stop.signal.aborted) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); };
      // Sent as an event, because a browser's event stream cannot read an error status.
      const refused = running >= 4 ? 'Four scans are already running. Try again in a minute.'
        : !config.isPublic ? '' : !limits.visitor.take(visitorOf(req)) ? 'You have done 12 scans in the last hour. Try again later.'
        : !limits.everyone.take('all') ? 'The scanner is very busy. Try again later.' : '';
      if (refused) { emit('failed', { message: refused }); return void res.end(); }
      running++;
      try {
        await scan({ input, home, scope: url.searchParams.get('scope') === 'main' ? 'main' : 'all', signal: stop.signal, emit });
      } catch (err) {
        if (!stop.signal.aborted) { console.error(err); emit('failed', { message: (err as Error).message }); }
      } finally { running--; }
      return void res.end();
    }
    json(res, { error: 'Not found' }, 404);
  } catch (err) {
    console.error(err);
    if (!res.headersSent) json(res, { error: 'Something went wrong. The terminal shows the details.' }, 500); else res.end();
  }
});

server.listen(config.port, config.isPublic ? '0.0.0.0' : '127.0.0.1', () => console.log(`Deal Scanner is running: http://localhost:${config.port}`));
