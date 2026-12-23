const $ = (id) => document.getElementById(id);
/** Everything on this page comes from other websites, so text is only ever set as text. */
const el = (tag, props = {}, ...children) => {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value == null) continue;
    if (key === 'class') node.className = value;
    else if (key in node) node[key] = value;
    else node.setAttribute(key, value);
  }
  node.append(...children.filter((c) => c != null && c !== false));
  return node;
};
const safe = (url) => (/^https?:\/\//i.test(url) ? url : undefined);
const link = (url, text, cls) => el('a', { href: safe(url), target: '_blank', rel: 'noopener noreferrer', class: cls }, text);

/**
 * The same page runs in two places. With the scanner's server behind it, it can
 * scan anything. On GitHub Pages there are only files, so it shows products
 * that were scanned beforehand.
 */
const site = await fetch('data/site.json').then((r) => (r.ok ? r.json() : null)).catch(() => null);
const countries = site?.countries ?? await (await fetch('api/countries')).json();
const byCode = new Map(countries.map((c) => [c.code, c]));
const ARTICLE = new Set('NL US GB AE PH BS DO GM MV SC CD CG KY VG TC SB'.split(' '));
/** For use inside a sentence: "in the Netherlands", "in Brazil". */
const inText = (code) => (ARTICLE.has(code) ? 'the ' : '') + byCode.get(code).name;
const store = { get: (k) => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* private window */ } } };

let state, stream, painting = false;
const blank = () => ({ target: null, prices: new Map(), sources: new Map(), vouchers: [], offers: [], leads: [], item: null, area: 'all', all: false, moreCodes: false, moreOffers: false, moreReveal: false, running: true, mine: null, voted: new Map() });

for (const c of countries) $('home').append(el('option', { value: c.code }, c.name));
$('home').value = store.get('home') ?? countries.find((c) => c.home)?.code ?? 'NL';

// ---- money ----------------------------------------------------------------

const money = (amount, currency = state.target.currency) => {
  const big = Math.abs(amount) >= 1000;
  return new Intl.NumberFormat('en', { style: 'currency', currency, currencyDisplay: 'narrowSymbol', ...(big && amount % 1 === 0 ? { maximumFractionDigits: 0 } : {}) }).format(amount);
};
const readMine = (text) => {
  const s = text.replace(/[^\d.,]/g, '');
  if (!s) return null;
  const n = Number(/[.,]\d{1,2}$/.test(s) ? s.slice(0, s.search(/[.,]\d{1,2}$/)).replace(/[.,]/g, '') + '.' + s.match(/\d{1,2}$/)[0] : s.replace(/[.,]/g, ''));
  return n > 0 ? n : null;
};

// ---- working out the answer -------------------------------------------------

/** Same product, same store: the only prices that may be compared with each other. */
function items() {
  const groups = new Map();
  for (const row of state.prices.values()) {
    const key = row.source + '|' + row.itemKey;
    if (!groups.has(key)) groups.set(key, { key, rows: [], source: row.source });
    groups.get(key).rows.push(row);
  }
  for (const g of groups.values()) {
    g.rows.sort((a, b) => a.converted - b.converted);
    g.home = g.rows.find((r) => r.country === state.target.home);
    g.name = (g.home ?? g.rows[0]).item;
    g.exact = g.rows.some((r) => r.confidence === 'exact');
  }
  return [...groups.values()].filter((g) => g.rows.length > 1 || g.home);
}

const TOP_UP = /\b(credits?|tokens?|coins?|gems|top.?up)\b/i;
function chosen(list) {
  const picked = list.find((g) => g.key === state.item);
  if (picked) return picked;
  // The main product: sold at home, with solid prices, seen in most countries, and not a top-up. Ties keep the store's own order.
  const most = Math.max(...list.map((g) => g.rows.length));
  const rank = (g) => (g.home ? 4 : 0) - (TOP_UP.test(g.name) ? 3 : 0) + (g.exact ? 2 : 0) + (g.rows.length >= most * 0.6 ? 1 : 0);
  const main = list.reduce((best, g) => (!best || rank(g) > rank(best) ? g : best), null);
  // The price somebody pays can point at another plan, but only when the main one is clearly out of range.
  const gap = (g) => (g.home ? Math.abs(Math.log(g.home.converted / state.mine)) : Infinity);
  if (!main || !state.mine || gap(main) < Math.log(1.8)) return main;
  return list.filter((g) => !TOP_UP.test(g.name)).reduce((best, g) => (gap(g) < gap(best) ? g : best), main);
}

// ---- drawing --------------------------------------------------------------

function paint() {
  if (painting) return;
  painting = true;
  // A timer, not an animation frame: those stop while the tab is in the background.
  setTimeout(() => { painting = false; draw(); }, 120);
}

function draw() {
  if (!state?.target) return;
  const { target } = state;
  $('title').textContent = target.title;
  $('site').textContent = target.host; $('site').href = safe(target.url);
  const sources = [...state.sources.values()];
  const total = sources.reduce((n, s) => n + Math.max(s.total, 1), 0), done = sources.reduce((n, s) => n + (s.state === 'done' ? Math.max(s.total, 1) : Math.min(s.checked, s.total)), 0);
  $('bar').value = state.running ? (total ? done / total : 0) : 1;
  $('bar').hidden = !state.running;
  $('stop').hidden = !state.running;
  const seen = new Set([...state.prices.values()].map((r) => r.country)).size;
  $('state').textContent = state.running ? `Scanning, ${seen} ${seen === 1 ? 'country' : 'countries'} with a price so far` : state.note;

  const list = items(), item = chosen(list);
  drawTag(item);
  drawPrices(list, item);
  drawCodes();
  drawOffers();
  drawSources(sources);
}

function drawTag(item) {
  const box = $('tag');
  const t = state.target, home = inText(t.home);
  const base = state.mine ?? item?.home?.converted;
  const best = item?.rows.find((r) => r.converted > 0);
  if (!best || (item.rows.length < 2 && state.running)) return void (box.hidden = true);
  box.hidden = false;
  const saving = base ? base - best.converted : 0;
  const cheaper = base && saving / base > 0.02 && best.country !== t.home;
  const mineWins = !cheaper && state.mine && state.mine < (item.home?.converted ?? Infinity);
  const show = mineWins ? { converted: state.mine } : cheaper || !item.home ? best : item.home;
  const parts = new Intl.NumberFormat('en', { style: 'currency', currency: t.currency, currencyDisplay: 'narrowSymbol' }).formatToParts(show.converted);
  const whole = parts.filter((p) => ['integer', 'group'].includes(p.type)).map((p) => p.value).join(''), cents = parts.find((p) => p.type === 'fraction')?.value;
  const why = el('p', { class: 'why' });
  if (cheaper) {
    why.append(`${show.currency === t.currency ? '' : `You pay ${money(show.amount, show.currency)} there. `}That is ${money(saving)} (${Math.round(saving / base * 100)}%) less than ${state.mine ? 'the ' + money(base) + ' you pay now' : money(base) + ' in ' + home}.`);
    const eu = byCode.get(t.home).eu && !byCode.get(show.country).eu && item.rows.find((r) => byCode.get(r.country).eu && (base - r.converted) / base > 0.02 && r.country !== t.home);
    if (eu) why.append(` Cheapest inside the EU: ${inText(eu.country)}, ${money(eu.converted)}.`);
    if (show.confidence !== 'exact') why.append(' This price is less certain, so check that it is the same plan.');
  } else if (mineWins) {
    why.append(`The lowest price found is ${money(best.converted)} in ${inText(best.country)}${item.home && best !== item.home ? `, and ${money(item.home.converted)} in ${home}` : ''}.`);
  } else if (item.rows.length < 2) why.append('No other country’s price could be read.');
  else if (item.home) why.append(state.mine && state.mine > item.home.converted * 1.02 ? `That is ${money(state.mine - item.home.converted)} less than you pay now.` : `None of the ${item.rows.length - 1} other countries is noticeably cheaper.`);
  else why.append(`It has no price in ${home}, so there is nothing to compare with.`);
  box.replaceChildren(
    el('div', {}, el('div', { class: 'what' }, item.name), el('div', { class: 'where' }, mineWins ? 'You already pay the lowest price' : cheaper ? `${state.running ? 'Cheapest so far' : 'Cheapest'} in ${inText(show.country)}` : item.home ? item.rows.length > 1 ? `${home[0].toUpperCase()}${home.slice(1)} already has the best price` : `The price in ${home}` : `Cheapest in ${inText(show.country)}`),
      why, safe(show.url) ? link(show.url, 'Open that page') : null),
    el('div', { class: 'price' }, el('span', { class: 'cur' }, parts.find((p) => p.type === 'currency').value), whole, cents ? el('sup', {}, cents) : null));
}

const LIMIT = 12;
function drawPrices(list, item) {
  const select = $('item');
  select.hidden = list.length < 2;
  if (document.activeElement !== select) {
    const names = Map.groupBy(list, (g) => g.name);
    select.replaceChildren(...list.map((g) => el('option', { value: g.key, selected: g === item }, names.get(g.name).length > 1 ? `${g.name} (${state.sources.get(g.source)?.name})` : g.name)));
  }
  const rows = $('rows');
  if (!item) {
    $('more').hidden = $('how').hidden = true;
    rows.replaceChildren(el('p', { class: 'quiet' }, state.running ? 'Looking for prices…' : 'No price could be read for this link. Try the link of the exact product or plan, or the app’s App Store link.'));
    return;
  }
  const base = state.mine ?? item.home?.converted;
  const inArea = item.rows.filter((r) => state.area === 'all' || byCode.get(r.country).eu || r === item.home);
  const max = Math.max(...inArea.map((r) => r.converted), base ?? 0);
  let shown = state.all ? inArea : inArea.slice(0, LIMIT);
  if (item.home && !shown.includes(item.home)) shown = [...shown, item.home];
  rows.replaceChildren(...shown.map((r) => {
    const diff = base ? Math.round((r.converted / base - 1) * 100) : null;
    const notes = [r.currency !== state.target.currency && money(r.amount, r.currency), r.regular && `Sale, normally ${money(r.regular, r.currency)}`, r.note].filter(Boolean).join('. ');
    const isHome = r === item.home;
    const bar = el('i'); bar.style.width = Math.max(2, r.converted / max * 100) + '%';
    return el('a', { class: `row${isHome ? ' home' : ''}${diff < 0 ? ' cheaper' : ''}`, href: safe(r.url), target: '_blank', rel: 'noopener noreferrer' },
      el('span', { class: 'name' }, byCode.get(r.country).name), el('span', { class: 'track' }, bar), el('span', { class: 'amount' }, money(r.converted)),
      el('span', { class: 'diff' }, isHome && !state.mine ? 'You' : diff === null ? '' : diff === 0 ? 'Same' : `${diff > 0 ? '+' : '−'}${Math.abs(diff)}%`),
      notes ? el('small', {}, notes) : null);
  }));
  $('more').hidden = inArea.length <= LIMIT;
  $('more').textContent = state.all ? 'Show fewer' : `Show all ${inArea.length} countries`;
  const buying = state.sources.get(item.source)?.buying;
  $('how').hidden = !buying;
  if (buying) $('how-text').replaceChildren(el('p', {}, buying), el('p', {}, 'Many shops say in their terms that you must buy in the country where you live, and can cancel an order that breaks this. Some countries, such as the US and Canada, add sales tax at checkout.'));
}

function drawCodes() {
  const box = $('codes'), good = state.vouchers.filter((v) => v.label !== 'Long shot'), weak = state.vouchers.filter((v) => v.label === 'Long shot');
  const busy = state.running && state.sources.get('vouchers')?.state !== 'done';
  const out = [];
  if (!good.length) out.push(el('p', { class: 'quiet entry' }, busy ? 'Searching coupon pages…' : weak.length ? 'No code looks trustworthy. The ones below each come from a single coupon site, and such codes are often made up.' : 'No codes found.'));
  const visible = state.moreCodes || !good.length ? [...good, ...weak.slice(0, state.moreCodes ? 40 : 3)] : good;
  for (const v of visible) out.push(codeEntry(v));
  const hidden = state.vouchers.length - visible.length;
  if (hidden > 0) out.push(el('button', { type: 'button', class: 'more', onclick: () => { state.moreCodes = true; draw(); } }, `Show ${hidden} long ${hidden === 1 ? 'shot' : 'shots'}`));
  const reveal = state.leads.filter((l) => l.code), pages = state.leads.filter((l) => !l.code);
  if (!busy && reveal.length) {
    out.push(el('h4', {}, 'Codes you can open on coupon sites'), el('p', { class: 'quiet' }, 'These sites show the code after a click.'),
      ...reveal.slice(0, state.moreReveal ? 24 : 6).map((l) => el('div', { class: 'entry' }, link(l.url, l.title), el('p', {}, l.site))));
    if (reveal.length > 6 && !state.moreReveal) out.push(el('button', { type: 'button', class: 'more', onclick: () => { state.moreReveal = true; draw(); } }, `Show ${reveal.length - 6} more`));
  }
  if (!busy && pages.length) out.push(el('details', {}, el('summary', {}, 'Pages that say they have a deal'), ...pages.map((l) => el('div', { class: 'entry' }, link(l.url, l.title), el('p', {}, l.site)))));
  if (out.length) keepOpen(box, out);
}
/** Redraws a list without closing a section somebody just opened. */
function keepOpen(box, nodes) {
  const open = box.querySelector('details')?.open;
  box.replaceChildren(...nodes);
  if (open) box.querySelector('details')?.setAttribute('open', '');
}

function codeEntry(v) {
  const voted = state.voted.get(v.code);
  const copy = el('button', { type: 'button', class: 'code', title: 'Copy this code', onclick: async () => {
    try { await navigator.clipboard.writeText(v.code); copy.textContent = 'Copied'; } catch { copy.textContent = v.code; }
    setTimeout(() => { copy.textContent = v.code; }, 1200);
  } }, v.code);
  const say = (worked) => async () => {
    state.voted.set(v.code, worked); draw();
    await fetch('api/vote', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ domain: state.target.domain, code: v.code, worked }) });
  };
  const trust = v.official ? 'Likely, from the shop itself' : `${v.label}, seen on ${v.sources.length} ${v.sources.length === 1 ? 'site' : 'sites'}`;
  return el('div', { class: 'entry' },
    el('div', { class: 'line' }, copy, el('span', { class: 'trust' + (v.label === 'Likely' ? ' likely' : '') }, trust)),
    el('p', {}, v.claim), el('p', {}, ...v.sources.slice(0, 4).flatMap((s, i) => [i ? ', ' : '', link(s.url, s.site)])),
    site ? null : voted === undefined ? el('div', { class: 'votes' }, el('button', { type: 'button', class: 'link', onclick: say(true) }, 'It worked'), el('button', { type: 'button', class: 'link', onclick: say(false) }, 'It did not work'))
      : el('p', {}, voted ? 'Saved. It will rank higher next time.' : 'Saved. It will rank lower next time.'));
}

const ORDER = ['trial', 'student', 'yearly', 'sale', 'free-plan', 'refund'];
function yearlyDeals() {
  const list = items(), out = [];
  for (const y of list) {
    const m = / \(yearly\)$/.test(y.name) && list.find((g) => g.source === y.source && g.name === y.name.replace('(yearly)', '(monthly)'));
    if (!m?.home || !y.home) continue;
    const saved = Math.round((1 - y.home.converted / (m.home.converted * 12)) * 100);
    if (saved > 1 && saved < 80) out.push({ kind: 'yearly', title: `${saved}% off when you pay yearly`, text: `${y.name.replace(' (yearly)', '')}: ${money(y.home.converted)} a year instead of 12 × ${money(m.home.converted)}.`, url: y.home.url, official: true });
  }
  return out;
}
function drawOffers() {
  const busy = state.running && state.sources.get('trials')?.state !== 'done';
  const list = [...yearlyDeals(), ...state.offers].sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind) || b.official - a.official);
  const trust = (o) => o.official ? 'From the shop itself' : o.reported ? (/\/issues\/\d+$/.test(o.url) ? 'Someone got this' : 'Source checked') : o.sites?.length > 1 ? `${o.sites.length} sites say so` : 'One site says so';
  const shown = state.moreOffers ? list : list.slice(0, 8);
  const out = shown.map((o) => el('div', { class: 'entry' },
    el('div', { class: 'line' }, link(o.url, o.title), el('span', { class: 'trust' + (o.official || o.reported ? ' likely' : '') }, trust(o))),
    o.who && el('p', { class: 'who' }, o.who), el('p', {}, o.text),
    o.claim && el('p', {}, link(o.claim, 'Check if your account gets it'))));
  if (!list.length) out.push(el('p', { class: 'quiet' }, busy ? 'Looking for trials…' : 'No free trial or special offer found.'));
  if (list.length > shown.length) out.push(el('button', { type: 'button', class: 'more', onclick: () => { state.moreOffers = true; draw(); } }, `Show ${list.length - shown.length} more`));
  if (site?.repo && state.target) {
    const form = `${site.repo}/issues/new?${new URLSearchParams({ template: 'offer.yml', title: 'Offer: ' + state.target.title, website: 'https://' + state.target.domain })}`;
    out.push(el('p', { class: 'report' }, 'Did your account get something else? ', link(form, 'Report it'), ' so others can check theirs.'));
  }
  $('offers').replaceChildren(...out);
}

function drawSources(sources) {
  $('sources').replaceChildren(el('table', { class: 'sources' }, el('tbody', {}, ...sources.map((s) => {
    const what = ['vouchers', 'trials'].includes(s.id) ? 'found' : s.found === 1 ? 'country' : 'countries';
    const notes = [s.message, s.blocked ? `${s.blocked} ${s.blocked === 1 ? 'page' : 'pages'} could not be read, mostly because the site refuses automated visits.` : ''].filter(Boolean).join(' ');
    return el('tr', {}, el('td', {}, s.name), el('td', {}, s.state === 'done' || s.found ? `${s.found} ${what}` : 'Working…'), el('td', {}, notes));
  }))));
}

// ---- running a scan -------------------------------------------------------

function fail(message) { $('error').textContent = message; $('error').hidden = !message; }
function finish(note) { stream?.close(); stream = null; if (state) { state.running = false; state.note = note; draw(); } loadRecent(); }

function start() {
  const q = $('q').value.trim();
  if (!q) return;
  if (site) return lookUp(q);
  stream?.close();
  fail('');
  state = blank();
  state.mine = readMine($('mine').value);
  store.set('home', $('home').value);
  $('recent').hidden = true;
  $('result').hidden = true;
  $('state').textContent = '';
  document.querySelector('.go').textContent = 'Opening…';
  setArea('all');
  const params = new URLSearchParams({ q, home: $('home').value, scope: $('quick').checked ? 'main' : 'all' });
  const mine = stream = new EventSource('api/scan?' + params);
  const on = (name, work) => mine.addEventListener(name, (e) => { if (stream === mine) { work(JSON.parse(e.data)); paint(); } });
  on('target', (t) => { state.target = t; $('result').hidden = false; document.querySelector('.go').textContent = 'Scan'; });
  on('source', (s) => state.sources.set(s.id, s));
  on('price', (r) => state.prices.set([r.source, r.itemKey, r.country].join('|'), r));
  on('vouchers', (v) => { state.vouchers = v; });
  on('offers', (o) => { state.offers = o; });
  on('leads', (l) => { state.leads = l; });
  on('done', ({ id }) => { history.replaceState(null, '', '?scan=' + id); finish('Scan finished'); });
  on('failed', ({ message }) => { document.querySelector('.go').textContent = 'Scan'; fail(message); finish('Scan failed'); });
  mine.onerror = () => { if (stream !== mine) return; document.querySelector('.go').textContent = 'Scan'; fail('The connection to the scanner was lost. Check that it is still running in the terminal, then scan again.'); finish('Scan interrupted'); };
}

async function openSaved(id) {
  const res = await fetch(site ? `data/${encodeURIComponent(id)}.json` : 'api/scans/' + encodeURIComponent(id));
  if (!res.ok) return fail('That scan is no longer saved.');
  const s = await res.json();
  if (site) forCountry(s, $('home').value);
  stream?.close(); stream = null; fail('');
  state = { ...blank(), target: s.target, vouchers: s.vouchers, offers: s.offers, leads: s.leads ?? [], running: false,
    prices: new Map(s.prices.map((r) => [[r.source, r.itemKey, r.country].join('|'), r])), sources: new Map(s.sources.map((x) => [x.id, x])),
    note: 'Scanned ' + new Date(s.at).toLocaleString('en', { dateStyle: 'medium', timeStyle: 'short' }) };
  $('q').value = s.target.input; $('home').value = s.target.home;
  if (site) { openId = id; state.mine = readMine($('mine').value); $('popular').hidden = $('missing').hidden = true; } else $('mine').value = '';
  $('result').hidden = false; $('recent').hidden = true;
  history.replaceState(null, '', '?scan=' + id);
  draw();
}

// ---- without a server -------------------------------------------------------

let openId = null;
/** Saved prices keep their own currency, so they can be shown for any home country. */
function forCountry(s, home) {
  const currency = byCode.get(home).currency, to = site.rates[currency];
  s.prices = s.prices.filter((r) => site.rates[r.currency]).map((r) => ({ ...r, converted: r.amount / site.rates[r.currency] * to }));
  s.target = { ...s.target, home, currency };
}
const address = (text) => { try { const u = new URL(/^https?:/i.test(text) ? text : 'https://' + text); return u.hostname.replace(/^www\./, '') + u.pathname.replace(/\/$/, ''); } catch { return ''; } };
const plain = (text) => text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

function findProduct(q) {
  const isLink = /^https?:/i.test(q) || /^[^\s/]+\.[a-z]{2,}(\/|$)/i.test(q);
  if (!isLink) {
    const word = plain(q);
    return word.length < 2 ? null : site.products.find((p) => plain(p.title) === word) ?? site.products.find((p) => plain(p.title).includes(word) || (plain(p.brand).length > 3 && word.includes(plain(p.brand)) && p.isApp));
  }
  const wanted = address(q), host = wanted.split('/')[0];
  // A service is one product, so any page of it will do. A shop sells many, so there the product has to match.
  return site.products.find((p) => address(p.url) === wanted)
    ?? site.products.find((p) => p.isApp && (host === p.domain || host.endsWith('.' + p.domain)))
    ?? site.products.find((p) => { const id = /\/app\/\d+|\/concept\/\d+|\/cfq7\w+/i.exec(p.url)?.[0]; return id && host === address(p.url).split('/')[0] && (wanted + '/').toLowerCase().includes(id.toLowerCase() + '/'); });
}

function lookUp(q) {
  fail('');
  const hit = findProduct(q);
  if (hit) return openSaved(hit.id);
  state = null; openId = null;
  $('result').hidden = true; $('popular').hidden = false; $('missing').hidden = false;
  history.replaceState(null, '', location.pathname);
  const live = site.live && `${site.live.replace(/\/$/, '')}/?${new URLSearchParams({ q, home: $('home').value })}`;
  const ask = site.repo && `${site.repo}/issues/new?${new URLSearchParams({ title: 'Add a product: ' + q.slice(0, 120), body: 'Please add this to the list: ' + q.slice(0, 500) })}`;
  $('missing').replaceChildren(...[
    el('p', {}, live ? 'That one is not in the list below, but the live scanner can look it up now.' : 'That one is not in the list yet. This site shows the products below, checked twice a day.'),
    live ? el('p', {}, link(live, 'Scan it live'), ' (the first visit can take a minute to start)') : null,
    ask ? el('p', {}, link(ask, 'Ask to add it'), ' on GitHub, or ', link(site.repo + '#readme', 'run the scanner yourself'), ' to scan any link.') : null].filter(Boolean));
}

function showPopular() {
  $('products').replaceChildren(...site.products.map((p) => el('button', { type: 'button', class: 'product', onclick: () => openSaved(p.id).then(() => $('result').scrollIntoView({ block: 'start' })) },
    el('b', {}, p.title), el('span', {}, p.domain))));
  $('popular').hidden = false;
}

async function loadRecent() {
  if (site) return;
  const list = await fetch('api/recent').then((r) => r.json(), () => []);
  $('recent').hidden = !list.length || Boolean(state?.running);
  $('recent').replaceChildren('Recent:', ...list.slice(0, 6).map((s) => el('button', { type: 'button', title: s.input, onclick: () => openSaved(s.id) }, `${s.title}, ${byCode.get(s.home)?.name ?? s.home}`)));
}

function setArea(area) {
  if (state) state.area = area;
  for (const b of document.querySelectorAll('[data-area]')) b.setAttribute('aria-pressed', String(b.dataset.area === area));
}
$('form').addEventListener('submit', (e) => { e.preventDefault(); start(); });
$('stop').addEventListener('click', () => finish('Stopped early'));
$('item').addEventListener('change', (e) => { state.item = e.target.value; e.target.blur(); draw(); });
$('more').addEventListener('click', () => { state.all = !state.all; draw(); });
$('mine').addEventListener('input', () => { if (state) { state.mine = readMine($('mine').value); draw(); } });
for (const b of document.querySelectorAll('[data-area]')) b.addEventListener('click', () => { setArea(b.dataset.area); draw(); });

// ---- deals feed -----------------------------------------------------------

let deals;
const ago = (at) => { const m = Math.round((Date.now() - at) / 60000); return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 2880 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`; };
async function showFeed() {
  if (!deals) {
    $('feed-note').textContent = 'Loading deals…'; $('feed').hidden = true;
    try {
      deals = await (await fetch(site ? 'data/feed.json' : 'api/feed')).json();
    } catch { $('feed-note').textContent = 'The deals could not be loaded. Check that the scanner is still running.'; return; }
    for (const code of new Set(deals.deals.map((d) => d.country))) $('feed-country').append(el('option', { value: code }, byCode.get(code).name));
  }
  const q = $('feed-q').value.trim().toLowerCase(), country = $('feed-country').value, free = $('feed-free').checked;
  const list = deals.deals.filter((d) => (!country || d.country === country) && (!free || d.free) && (!q || `${d.title} ${d.shop}`.toLowerCase().includes(q)));
  $('feed-note').textContent = `${list.length} ${list.length === 1 ? 'deal' : 'deals'}, newest first.${deals.failed.length ? ` Not reachable now: ${deals.failed.join(', ')}.` : ''}`;
  $('feed').hidden = !list.length;
  $('feed').replaceChildren(...list.map((d) => el('div', { class: 'deal' }, el('b', {}, d.price || (d.free ? 'Free' : '')), el('div', {}, link(d.url, d.title), el('p', {}, [d.shop, byCode.get(d.country).name, d.source, d.at && ago(d.at)].filter(Boolean).join(', '))))));
}
for (const id of ['feed-q', 'feed-country', 'feed-free']) $(id).addEventListener('input', showFeed);
for (const b of document.querySelectorAll('[data-view]')) b.addEventListener('click', () => {
  for (const x of document.querySelectorAll('[data-view]')) { if (x === b) x.setAttribute('aria-current', 'page'); else x.removeAttribute('aria-current'); $('view-' + x.dataset.view).hidden = x !== b; }
  if (b.dataset.view === 'feed') showFeed();
});

const query = new URLSearchParams(location.search);
if (site) {
  $('quick-label').hidden = true;
  document.querySelector('.go').textContent = 'Compare';
  document.querySelector('[data-view=scan]').textContent = 'Compare prices';
  $('home').addEventListener('change', () => { store.set('home', $('home').value); if (openId) openSaved(openId); });
  $('credits').append(` Checked ${new Date(site.at).toLocaleString('en', { dateStyle: 'medium', timeStyle: 'short' })}. `, site.repo ? link(site.repo, 'Source on GitHub') : '');
  showPopular();
}
if (query.get('scan')) await openSaved(query.get('scan'));
else {
  if (query.get('q')) { $('q').value = query.get('q').slice(0, 2000); if (byCode.has(query.get('home'))) $('home').value = query.get('home'); $('q').focus(); }
  loadRecent();
}
