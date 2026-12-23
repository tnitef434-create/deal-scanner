import { MAIN, currencyOf, orderCountries } from './core/countries.ts';
import { saveScan } from './core/db.ts';
import { identify, plain } from './core/identify.ts';
import { convert, loadRates } from './core/money.ts';
import type { Emit, Lead, Offer, PriceRow, SourceStatus, Voucher } from './core/types.ts';
import { appStore } from './prices/appstore.ts';
import { gog, googlePlay, microsoft, playstation, steam } from './prices/games.ts';
import { website } from './prices/website.ts';
import { findTrials } from './offers/trials.ts';
import { findVouchers } from './offers/vouchers.ts';

const PRICE_SOURCES = [appStore, steam, gog, playstation, microsoft, googlePlay, website];

export interface ScanOptions { input: string; home: string; scope: 'main' | 'all'; signal: AbortSignal; emit: Emit; search?: boolean }

export async function scan({ input, home, scope, signal, emit, search }: ScanOptions) {
  const currency = currencyOf(home);
  const [rates, target] = await Promise.all([loadRates(), identify(input, home, signal)]);
  target.search = search ?? true;
  const info = { input, url: target.finalUrl, host: target.host, domain: target.domain, brand: target.brand, title: target.title, blocked: target.blocked, home, currency, scope };
  emit('target', info);

  const statuses = new Map<string, SourceStatus>();
  const rows = new Map<string, PriceRow>();
  let vouchers: Voucher[] = [], offers: Offer[] = [], leads: Lead[] = [];

  const tracker = (id: string, name: string, buying?: string) => {
    const status: SourceStatus = { id, name, state: 'running', checked: 0, total: 0, found: 0, blocked: 0, buying };
    statuses.set(id, status);
    emit('source', status);
    return (patch: Partial<SourceStatus>) => { Object.assign(status, Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined))); emit('source', status); };
  };
  const guard = async (update: (p: Partial<SourceStatus>) => void, work: Promise<void>) => {
    try { await work; } catch (err) { if (!signal.aborted) { console.error(err); update({ message: (err as Error).message }); } }
    if (!signal.aborted) update({ state: 'done' });
  };

  const priceJobs = PRICE_SOURCES.filter((s) => s.applies(target)).map((s) => {
    const update = tracker(s.id, s.name, s.buying);
    return guard(update, s.run({
      target, home, signal, progress: update,
      countries: orderCountries(home, scope),
      price(row) {
        const converted = convert(row.amount, row.currency, currency, rates);
        if (converted === null || signal.aborted) return;
        const full: PriceRow = { ...row, source: s.id, converted };
        rows.set(`${s.id}|${row.itemKey}|${row.country}`, full);
        update({ found: new Set([...rows.values()].filter((r) => r.source === s.id).map((r) => r.country)).size });
        emit('price', full);
      },
    }));
  });

  const codes = tracker('vouchers', 'Voucher codes'), trials = tracker('trials', 'Free trials and other offers');
  await Promise.all([
    ...priceJobs,
    guard(codes, findVouchers(target, home, signal, {
      progress: codes,
      vouchers: (list) => emit('vouchers', vouchers = list),
      leads: (list) => emit('leads', leads = list),
    })),
    guard(trials, findTrials(target, home, signal, { progress: trials, offers: (list) => emit('offers', offers = list) })),
  ]);
  if (signal.aborted) return;
  const id = saveScan(input, home, target.title === target.brand || plain(target.title).includes(plain(target.brand)) ? target.title : `${target.title} (${target.brand})`,
    { target: info, prices: [...rows.values()], sources: [...statuses.values()], vouchers, offers, leads, at: Date.now() });
  emit('done', { id, countries: scope === 'main' ? MAIN.length : undefined });
}
