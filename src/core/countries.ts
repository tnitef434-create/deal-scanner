import { config } from '../config.ts';

const CURRENCY: Record<string, string> = {
  AF: 'AFN', AL: 'ALL', DZ: 'DZD', AO: 'AOA', AI: 'XCD', AG: 'XCD', AR: 'ARS', AM: 'AMD', AU: 'AUD', AT: 'EUR', AZ: 'AZN',
  BS: 'BSD', BH: 'BHD', BB: 'BBD', BY: 'BYN', BE: 'EUR', BZ: 'BZD', BJ: 'XOF', BM: 'BMD', BT: 'BTN', BO: 'BOB', BA: 'BAM', BW: 'BWP',
  BR: 'BRL', VG: 'USD', BN: 'BND', BG: 'EUR', BF: 'XOF', KH: 'KHR', CM: 'XAF', CA: 'CAD', CV: 'CVE', KY: 'KYD', TD: 'XAF', CL: 'CLP',
  CN: 'CNY', CO: 'COP', CD: 'CDF', CG: 'XAF', CR: 'CRC', CI: 'XOF', HR: 'EUR', CY: 'EUR', CZ: 'CZK', DK: 'DKK', DM: 'XCD', DO: 'DOP',
  EC: 'USD', EG: 'EGP', SV: 'USD', EE: 'EUR', SZ: 'SZL', FJ: 'FJD', FI: 'EUR', FR: 'EUR', GA: 'XAF', GM: 'GMD', GE: 'GEL', DE: 'EUR',
  GH: 'GHS', GR: 'EUR', GD: 'XCD', GT: 'GTQ', GW: 'XOF', GY: 'GYD', HN: 'HNL', HK: 'HKD', HU: 'HUF', IS: 'ISK', IN: 'INR', ID: 'IDR',
  IQ: 'IQD', IE: 'EUR', IL: 'ILS', IT: 'EUR', JM: 'JMD', JP: 'JPY', JO: 'JOD', KZ: 'KZT', KE: 'KES', KR: 'KRW', XK: 'EUR', KW: 'KWD',
  KG: 'KGS', LA: 'LAK', LV: 'EUR', LB: 'LBP', LR: 'LRD', LY: 'LYD', LT: 'EUR', LU: 'EUR', MO: 'MOP', MG: 'MGA', MW: 'MWK', MY: 'MYR',
  MV: 'MVR', ML: 'XOF', MT: 'EUR', MR: 'MRU', MU: 'MUR', MX: 'MXN', FM: 'USD', MD: 'MDL', MN: 'MNT', ME: 'EUR', MS: 'XCD', MA: 'MAD',
  MZ: 'MZN', MM: 'MMK', NA: 'NAD', NR: 'AUD', NP: 'NPR', NL: 'EUR', NZ: 'NZD', NI: 'NIO', NE: 'XOF', NG: 'NGN', MK: 'MKD', NO: 'NOK',
  OM: 'OMR', PK: 'PKR', PW: 'USD', PA: 'USD', PG: 'PGK', PY: 'PYG', PE: 'PEN', PH: 'PHP', PL: 'PLN', PT: 'EUR', QA: 'QAR', RO: 'RON',
  RU: 'RUB', RW: 'RWF', ST: 'STN', SA: 'SAR', SN: 'XOF', RS: 'RSD', SC: 'SCR', SL: 'SLE', SG: 'SGD', SK: 'EUR', SI: 'EUR', SB: 'SBD',
  ZA: 'ZAR', ES: 'EUR', LK: 'LKR', KN: 'XCD', LC: 'XCD', VC: 'XCD', SR: 'SRD', SE: 'SEK', CH: 'CHF', TW: 'TWD', TJ: 'TJS', TZ: 'TZS',
  TH: 'THB', TO: 'TOP', TT: 'TTD', TN: 'TND', TR: 'TRY', TM: 'TMT', TC: 'USD', AE: 'AED', UG: 'UGX', UA: 'UAH', GB: 'GBP', US: 'USD',
  UY: 'UYU', UZ: 'UZS', VU: 'VUV', VE: 'VES', VN: 'VND', YE: 'YER', ZM: 'ZMW', ZW: 'USD',
};

/** Countries with their own shops or price tiers, roughly by how useful they are to check. */
export const MAIN = (
  'NL TR IN NG EG BR AR PK PH ID VN UA PL US GB DE FR ES IT BE ZA MX CO CL PE MY TH KZ RO HU CZ SE NO DK FI ' +
  'CH AT IE PT GR BG HR SK SI LT LV EE CA AU NZ JP KR TW HK SG AE SA QA KW IL MA KE BD LK CY MT LU IS RS GE UY CR'
).split(' ').filter((c) => c in CURRENCY);

export const EU = new Set('AT BE BG HR CY CZ DK EE FI FR DE GR HU IE IT LV LT LU MT NL PL PT RO SK SI ES SE'.split(' '));

const names = new Intl.DisplayNames(['en'], { type: 'region' });
export const ALL = Object.keys(CURRENCY);
export const isCountry = (code: string) => code.toUpperCase() in CURRENCY;
export const countryName = (code: string) => names.of(code) ?? code;
export const currencyOf = (code: string) => CURRENCY[code] ?? 'USD';

/** Main language of a country, for example "pt" for BR. */
export const languageOf = (code: string) => new Intl.Locale('und-' + code).maximize().language;

const LANGUAGES = new Set('en nl de fr es it pt pl tr sv no nb da fi cs sk hu ro bg hr sl lt lv et el uk ru ar he ja ko zh th vi id ms hi ka sr is ca'.split(' '));
export const isLanguage = (code: string) => LANGUAGES.has(code.toLowerCase());

export function orderCountries(home: string, scope: 'main' | 'all'): string[] {
  const list = scope === 'all' ? [...MAIN, ...ALL] : MAIN;
  return [...new Set([home, ...list])];
}

export const countryList = () => ALL
  .map((code) => ({ code, name: countryName(code), currency: currencyOf(code), eu: EU.has(code), home: code === config.home }))
  .sort((a, b) => a.name.localeCompare(b.name));
