export type Confidence = 'exact' | 'estimated';

export interface PriceRow {
  source: string;
  country: string;
  /** Groups the same product across countries. */
  itemKey: string;
  item: string;
  amount: number;
  currency: string;
  /** Price before a running discount, in the same currency. */
  regular?: number;
  url: string;
  confidence: Confidence;
  note?: string;
  /** Filled in by the scan: the price in the shopper's currency. */
  converted?: number;
}

export interface Voucher {
  code: string;
  claim: string;
  score: number;
  label: 'Likely' | 'Possible' | 'Long shot';
  official: boolean;
  sources: { url: string; site: string }[];
  votes: { up: number; down: number };
  seen?: number;
}

export interface Offer {
  kind: 'trial' | 'free-plan' | 'student' | 'yearly' | 'refund' | 'sale';
  title: string;
  text: string;
  url: string;
  official: boolean;
  /** Who can get it, when it is not for everyone. */
  who?: string;
  /** The shop's own link that shows the offer to accounts that qualify. */
  claim?: string;
  /** Other sites that mention the same offer. */
  sites?: string[];
  /** Someone saw this in their own account. */
  reported?: boolean;
  /** The page says this one has ended. */
  over?: boolean;
  seen?: number;
}

export interface Lead { title: string; url: string; site: string; snippet: string; /** The page has a code, shown after a click. */ code?: boolean; seen?: number }

export interface Target {
  input: string;
  url: string;
  host: string;
  domain: string;
  brand: string;
  title: string;
  blocked: boolean;
  blockReason?: string;
  appStoreId?: string;
  playId?: string;
  /** False when web search should be left out for this scan. */
  search?: boolean;
  html: string;
  finalUrl: string;
}

export interface SourceStatus {
  id: string;
  name: string;
  state: 'running' | 'done' | 'skipped';
  checked: number;
  total: number;
  found: number;
  blocked: number;
  message?: string;
  buying?: string;
}

export type Emit = (event: string, data: unknown) => void;

export interface PriceContext {
  target: Target;
  home: string;
  /** Home first, then popular countries, then all others. */
  countries: string[];
  signal: AbortSignal;
  price(row: Omit<PriceRow, 'source' | 'converted'>): void;
  progress(p: { total?: number; checked?: number; blocked?: number; message?: string }): void;
}

export interface PriceSource {
  id: string;
  name: string;
  /** What a shopper has to do to really get a foreign price here. */
  buying: string;
  applies(target: Target): boolean;
  run(ctx: PriceContext): Promise<void>;
}
