import assert from 'node:assert/strict';
import { test } from 'node:test';
import { codesInPage, codesInText, looksLikeCode, rank } from '../src/offers/vouchers.ts';
import { isFree } from '../src/offers/feed.ts';
import { offersInText } from '../src/offers/trials.ts';

const codes = (text: string, brand = 'NordVPN') => codesInText(text, brand).map((c) => c.code);
test('finds codes in several languages', () => {
  assert.deepEqual(codes('Use code SAVE20 at NordVPN for 20% off'), ['SAVE20']);
  assert.deepEqual(codes('NordVPN kortingscode: KERST15 voor 15% korting'), ['KERST15']);
  assert.deepEqual(codes('Mit dem Gutscheincode PAYPAL150 bekommt ihr 150 €'), ['PAYPAL150']);
  assert.deepEqual(codes('the coupon code cybersec2y for the 2-year plan'), ['cybersec2y']);
});
test('skips ordinary words, dates and expired codes', () => {
  assert.deepEqual(codes('Promo codes for December 2026. Coupon code HERE. Discount code NordVPN. code needed'), []);
  assert.deepEqual(codes('Code OLD50 expired last week'), []);
  for (const no of ['FREE', '2026', '15GB', 'GTM-WWBWRXL', 'aB3xY9', 'a1b2c3d4e5']) assert.equal(looksLikeCode(no, 'x'), false, no);
});
test('skips the visible ending of a hidden code', () => assert.deepEqual(codes('Great NordVPN deal. Show Code SH30 PROMO CODE. 83% korting Pak deze code BFOF'), []));
test('reads codes from copy buttons', () => {
  assert.deepEqual(codesInPage('<li>NordVPN 10% off <button data-clipboard-text="NORD10">Copy</button></li>', 'NordVPN').map((c) => c.code), ['NORD10']);
});
test('trusts the shop itself most, then agreement between sites', () => {
  const page = (site: string, text: string) => ({ url: 'https://' + site, site, about: true, fresh: false, codes: codesInText(text, 'Acme') });
  const list = rank([page('acme.com', 'Acme code OWN10 gives 10% off'), page('a.com', 'Acme code TWO20 gives 20% off'), page('b.com', 'Acme code TWO20 gives 20% off'),
    page('c.com', 'Acme code ONE30 gives 30% off'), page('d.com', 'Acme fans: 40% off at Temu with code TEMU40')], { domain: 'acme.com', brand: 'Acme' }, new Map([['ONE30', { up: 0, down: 1 }]]));
  assert.deepEqual(list.map((v) => [v.code, v.label]).slice(0, 2), [['OWN10', 'Likely'], ['TWO20', 'Possible']]);
  assert.ok(!list.some((v) => v.code === 'ONE30' && v.label !== 'Long shot'));
});
test('finds trials and other offers', () => {
  const titles = (t: string) => offersInText(t, 'https://a.com', true).map((o) => o.title);
  assert.deepEqual(titles('Start your free trial. Get a 7-day free trial today.'), ['7-day free trial']);
  assert.deepEqual(titles('Save 20% with annual billing'), ['20% off when you pay yearly']);
  assert.deepEqual(titles('We do not offer a free trial, no 7-day free trial'), []);
  assert.deepEqual(titles('Try 3 months of Premium Individual for $0, then more'), ['3 months for $0']);
  assert.deepEqual(titles('30-day money-back guarantee'), ['30-day money-back guarantee']);
});
test('only calls a deal free when nothing has to be paid', () => {
  assert.ok(isFree('Free Critterz Game', '') && isFree('Gratis e-book', '€0'));
  for (const [title, price] of [['Lays 2+2 gratis', '4zł'], ['Soap 1+1 gratis', ''], ['TV + free shipping', ''], ['Saw + szlifierka gratis', '598zł']]) assert.ok(!isFree(title, price), title);
});
