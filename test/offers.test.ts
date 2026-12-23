import assert from 'node:assert/strict';
import { test } from 'node:test';
import { codesInPage, codesInText, looksLikeCode, rank } from '../src/offers/vouchers.ts';
import { isFree } from '../src/offers/feed.ts';
import { audienceOf, isOver } from '../src/offers/audience.ts';
import { hiddenCodes } from '../src/offers/coupons.ts';
import { readReport } from '../src/offers/reported.ts';
import { claimLinks, offersInPage, offersInText } from '../src/offers/trials.ts';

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
  assert.deepEqual(titles('Try 3 months of Premium Individual for $0, then more'), ['3 months free']);
  assert.deepEqual(titles('30-day money-back guarantee'), ['30-day money-back guarantee']);
});
test('only calls a deal free when nothing has to be paid', () => {
  assert.ok(isFree('Free Critterz Game', '') && isFree('Gratis e-book', '€0'));
  for (const [title, price] of [['Lays 2+2 gratis', '4zł'], ['Soap 1+1 gratis', ''], ['TV + free shipping', ''], ['Saw + szlifierka gratis', '598zł']]) assert.ok(!isFree(title, price), title);
});
test('says who an offer is for', () => {
  const who = (t: string) => offersInText(t, 'https://news.example/a', false, 'ChatGPT').map((o) => [o.title, o.who]);
  assert.deepEqual(who('Some users of ChatGPT get one month of Plus free this week.'), [['1 month free', 'Only some accounts']]);
  assert.deepEqual(who('ChatGPT Plus: 3 months free. Only for new subscribers.'), [['3 months free', 'New customers']]);
  assert.deepEqual(who('Revolut customers get 6 months of ChatGPT Go free.'), [['6 months free', 'Revolut customers']]);
  assert.equal(audienceOf('Welcome back offer'), 'Past customers');
  assert.equal(audienceOf('Try it today'), undefined);
  assert.equal(audienceOf('Each friend who buys it earns you three free months'), 'When you invite a friend');
});
test('leaves out trials of the site itself, old years and what does not exist', () => {
  const none = (t: string) => assert.deepEqual(offersInText(t, 'https://costgoat.com/a', false, 'ChatGPT'), [], t);
  none('ChatGPT prices compared. CostGoat is free for 7 days.');
  none('In spring 2025 ChatGPT gave students two free months.');
  none('ChatGPT has a free month? There is no 30-day free trial for ChatGPT.'.slice(23));
});
test('notices when an offer is over', () => {
  const now = Date.UTC(2026, 11, 23);
  for (const t of ['The public offer closed on October 31, 2026', 'Offer ends July 6, 2026', 'no longer available', 'Closed to new claims on 21 January 2026']) assert.ok(isOver(t, now), t);
  for (const t of ['Offer ends December 31, 2026', 'until January 7, 2027', 'Ends in 2 days']) assert.ok(!isOver(t, now), t);
});
test('reads tables of offers and the link to claim them', () => {
  const html = '<title>Acme</title><table><tr><th>Offer</th><th>Who qualifies</th><th>What</th></tr><tr><td><a href="https://acme.com/?promo_campaign=one-free&amp;x=1">Holiday</a></td><td>Selected accounts only</td><td>One month free</td></tr><tr><td>Old</td><td>Students</td><td>4 months free</td><td>Closed October 1, 2026</td></tr></table>';
  const [first, second] = offersInPage(html, 'https://news.example/a', false, 'acme.com', 'Acme');
  assert.deepEqual([first.title, first.who, first.claim, second.over], ['1 month free', 'Only some accounts', 'https://acme.com/?promo_campaign=one-free&x=1', true]);
  assert.deepEqual(claimLinks('https://evil-acme.com/?promo=free https://acme.com/?utm_campaign=x', 'acme.com'), []);
});
test('links to offers with a hidden code, without guessing the code', () => {
  const html = '<div><div><h3>15% off 2-year plans</h3><p>For new and old customers</p><a>Get Code</a></div><div><h3>20% Hostinger Gutschein</h3><p>Another shop altogether here</p><a>Get Code</a></div></div>';
  assert.deepEqual(hiddenCodes(html, 'https://c.com/x', 'c.com', 'NordVPN', true).map((l) => l.title), ['15% off 2-year plans']);
});
test('reads a report, but only links to the shop itself', () => {
  const body = (link: string) => `### Website\n\nhttps://www.chatgpt.com/\n\n### What did you get?\n\n1 month free\n\n### Who got it?\n\nOnly some accounts\n\n### Country\n\n_No response_\n\n### Link to the offer\n\n${link}`;
  assert.equal(readReport(body('https://chatgpt.com/?promo=x'), 'u')?.claim, 'https://chatgpt.com/?promo=x');
  assert.equal(readReport(body('https://chatgpt.com.evil.com/'), 'u')?.claim, undefined);
  assert.equal(readReport('hello', 'u'), null);
});
test('a bonus with a plan or a refund period is not a free trial', () => {
  const found = (t: string) => offersInText(t, 'https://a.com', true).filter((o) => o.kind !== 'refund').map((o) => `${o.kind}: ${o.title}`);
  assert.deepEqual(found('Get the 2-year plan + 3 months free'), ['sale: 3 extra months when you buy a plan']);
  assert.deepEqual(found('Try it free for 30 days with our money-back guarantee'), []);
  assert.deepEqual(found('Get 3 months free'), ['trial: 3 months free']);
});
