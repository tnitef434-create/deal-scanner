import type { Rates } from './money.ts';

export interface Listing { name: string; amount: number; currency: string; regular?: number }
export interface Matched extends Listing { key: string; label: string; alsoAt?: number }

const PERIOD = /\b(month|monthly|maand|monat|mois|mes|year|yearly|annual|annually|jaar|jahr|week|weekly|day|daily|lifetime|quarter|1y|1m|12m)/i;
const slug = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '');

/**
 * Stores list several prices under one name ("SuperGrok" for 30 and for 300).
 * This sorts them into tiers by value, so a monthly price in one country is
 * only ever compared with the monthly price in another.
 */
export class VariantBook {
  private tiers = new Map<string, number[]>();
  /** How many tiers per name came from the reference countries. Only those say what a plan is. */
  private trusted = new Map<string, number>();
  private rates: Rates;
  constructor(rates: Rates) { this.rates = rates; }

  private euros = (l: Listing) => (this.rates[l.currency] ? l.amount / this.rates[l.currency] : null);

  /** Learns the plans from a country whose prices are normal: the shopper's own, or the US. */
  learn(listings: Listing[]) {
    this.match(listings);
    for (const [id, tiers] of this.tiers) this.trusted.set(id, tiers.length);
  }

  match(listings: Listing[]): Matched[] {
    const out = new Map<string, Matched & { euros: number }>();
    // With as many different prices as known tiers, order decides: cheap to cheap, dear to dear.
    // That holds even where a whole country is far cheaper than the reference.
    const ranked = new Map<string, number[]>();
    for (const [id, group] of Map.groupBy(listings, (l) => slug(l.name))) {
      const known = this.tiers.get(id);
      const values = [...new Set(group.map(this.euros).filter((e): e is number => e !== null && e > 0))].sort((a, b) => a - b);
      if (known && known.length > 1 && values.length === known.length) {
        const order = [...known].sort((a, b) => a - b);
        if (values.every((v, i) => Math.abs(Math.log(v / order[i])) < Math.log(8))) ranked.set(id, values);
      }
    }
    for (const l of listings) {
      const euros = this.euros(l);
      if (euros === null || euros <= 0) continue;
      const id = slug(l.name);
      const tiers = this.tiers.get(id) ?? this.tiers.set(id, []).get(id)!;
      let index = -1, distance = Math.log(3.2);
      // A name with one plan and one price is the same plan, even at a tenth of the price elsewhere.
      if (this.trusted.get(id) === 1 && euros < tiers[0] && euros > tiers[0] / 15 && listings.filter((x) => slug(x.name) === id).length === 1) { index = 0; distance = 0; }
      tiers.forEach((t, i) => {
        const d = Math.abs(Math.log(euros / t));
        if (d < distance) { distance = d; index = i; }
      });
      const rank = ranked.get(id)?.indexOf(euros) ?? -1;
      if (rank >= 0) index = tiers.indexOf([...tiers].sort((a, b) => a - b)[rank]);
      if (index < 0) index = tiers.push(euros) - 1;
      const key = `${id}#${index}`;
      const seen = out.get(key);
      if (!seen) out.set(key, { ...l, name: l.name.trim(), key, label: '', euros });
      else if (Math.abs(seen.amount - l.amount) > 0.005) seen.alsoAt ??= l.amount;
    }
    return [...out.values()].map(({ euros: _, ...m }) => ({ ...m, label: this.label(m.key, m.name) }));
  }

  private label(key: string, name: string): string {
    const [id, index] = key.split('#');
    const tiers = this.tiers.get(id)!.slice(0, this.trusted.get(id) ?? Infinity);
    const mine = tiers[Number(index)];
    if (mine === undefined) return `${name} (another plan)`;
    if (tiers.length < 2 || PERIOD.test(name)) return name;
    if (tiers.some((t) => t / mine >= 5 && t / mine <= 13)) return `${name} (monthly)`;
    if (tiers.some((t) => mine / t >= 5 && mine / t <= 13)) return `${name} (yearly)`;
    return `${name} (option ${[...tiers].sort((a, b) => a - b).indexOf(mine) + 1})`;
  }
}
