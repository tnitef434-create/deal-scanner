/** Who can get an offer. Most free months are not for everyone, and that is what people need to know. */
const PARTNERS = /\b(Revolut|Nubank|N26|Klarna|PayPal|Vodafone|Telekom|T-Mobile|KPN|Ziggo|Odido|Verizon|AT&T|Comcast|Xfinity|O2|EE|Orange|Telkomsel|Airtel|Jio|Microsoft Rewards|Game Pass|Amazon Prime|Walmart\+|Instacart|Samsung|Google One|PlayStation Plus|Mastercard|Visa|American Express|Amex|Chase|Starbucks|Shopee\w*|PhonePe|Paytm)\b/i;

const RULES: [RegExp, string][] = [
  [/\b(?:refer(?:ral|red|ring)?(?: a)? friends?|each friend|friends? who|invite (?:a friend|friends|link))\b/i, 'When you invite a friend'],
  [/\b(?:veterans?|military|service ?members?|armed forces)\b/i, 'Veterans and military'],
  [/\b(?:teachers?|educators?|faculty|researchers?)\b/i, 'Teachers and researchers'],
  [/\b(?:nurses?|healthcare workers?|first responders?)\b/i, 'Care and emergency workers'],
  [/\b(?:students?|college|university|studenten|étudiants?)\b/i, 'Students'],
  [/\b(?:select(?:ed)?|some|certain|specific|targeted|chosen|eligible) (?:\w+ )?(?:accounts?|users?|customers?|members?|people|subscribers?)\b|\baccounts? (?:that )?\w+ (?:accepts?|judges?|selects?)|\bif (?:you're|you are|your account is) eligible|\b(?:invited|by invitation|invite[- ]only|invitation[- ]only)\b|\bnot (?:everyone|all (?:users|accounts))|\bonly shows? up\b|\bgeselecteerde\b|\bausgewählte\b/i, 'Only some accounts'],
  [/\b(?:returning|former|lapsed|previous|past|cancell?ed)\s(?:\w+ )?(?:subscribers?|customers?|members?|users?)|\bwin[- ]?back\b|\bwelcome[- ]back\b|\bcome back\b|\brejoin\b|\bre-?subscrib/i, 'Past customers'],
  [/\bnew (?:[\w+-]+ ){0,3}(?:customers?|users?|subscribers?|members?|accounts?)\b|\bfirst[- ]time\b|\b(?:never|haven'?t|hasn'?t|not) (?:yet )?(?:had|tried|used|subscribed)|\bnew to \w+|\bnieuwe (?:klanten|leden|gebruikers)|\bneukunden\b|\bnouveaux (?:clients|abonnés)/i, 'New customers'],
];

export function audienceOf(text: string): string | undefined {
  const partner = PARTNERS.exec(text)?.[1];
  if (partner && /\b(?:customers?|members?|plan|card|with|through|via|from|get|offers?|includes?)\b/i.test(text)) return `${partner} customers`;
  return RULES.find(([pattern]) => pattern.test(text))?.[1];
}

const MONTHS = 'jan feb mar apr may jun jul aug sep oct nov dec'.split(' ');
const SEASONS: [RegExp, number, number][] = [[/\bsummer (?:promo|sale|special|offer|deal)/i, 5, 8], [/\bspring (?:promo|sale|special|offer|deal)/i, 2, 5], [/\bhalloween\b/i, 9, 10], [/\bblack friday\b/i, 10, 11], [/\b(?:holiday|christmas) (?:promo|sale|special|offer|deal)/i, 10, 0]];
/** True when the text itself says the offer has ended. */
export function isOver(text: string, now = Date.now()): boolean {
  if (/\b(?:has|have|is|was|are|now|offer|promotion|deal|public offer) (?:now )?(?:ended|closed|expired|over|discontinued)\b|\bno longer (?:available|offered|valid|works)|^\s*(?:ended|closed|expired)\b|\b(?:ended|closed)(?: to new claims)?(?: on)? (?:\d|[A-Z][a-z]{2,8} \d)|\bverlopen\b|\babgelaufen\b/i.test(text)) return true;
  // A summer promo in December is an old page.
  const month = new Date(now).getUTCMonth();
  for (const [word, from, to] of SEASONS) if (word.test(text) && (from <= to ? month < from || month > to : month < from && month > to)) return true;
  for (const m of text.matchAll(/\b(?:until|ends?(?: on)?|through|expires?(?: on)?|valid (?:till|to)|before|by)\s+(?:(\d{1,2})(?:st|nd|rd|th)?\s+)?(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s*(\d{1,2})?(?:st|nd|rd|th)?,?\s+(20\d\d)/gi)) {
    if (Date.UTC(Number(m[4]), MONTHS.indexOf(m[2].toLowerCase()), Number(m[1] ?? m[3] ?? 28) + 1) < now) return true;
  }
  return false;
}
