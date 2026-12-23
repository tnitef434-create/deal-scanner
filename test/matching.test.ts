import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as cheerio from 'cheerio';
import { announcedVariants, domainVariants, localePattern } from '../src/core/locales.ts';
import { pickApp, siteOf, steamName } from '../src/core/identify.ts';
import { VariantBook } from '../src/core/variants.ts';
import { pagePrice, structuredPrice, visiblePrice } from '../src/prices/extract.ts';
import { productToken, similarNames } from '../src/prices/website.ts';

const rates = { EUR: 1, USD: 1, TRY: 50, ARS: 1700 };
const row = (name: string, amount: number, currency = 'EUR') => ({ name, amount, currency });

test('keeps monthly and yearly prices with the same name apart', () => {
  const book = new VariantBook(rates);
  assert.deepEqual(book.match([row('Pro', 30), row('Pro', 300)]).map((m) => m.label), ['Pro (monthly)', 'Pro (yearly)']);
  assert.deepEqual(book.match([row('Pro', 13000, 'TRY'), row('Pro', 1300, 'TRY')]).map((m) => m.key), ['pro#1', 'pro#0']);
});
test('matches by order where a whole country is much cheaper', () => {
  const book = new VariantBook(rates);
  book.match([row('Personal', 10), row('Personal', 99)]);
  assert.deepEqual(book.match([row('Personal', 3699, 'ARS'), row('Personal', 36990, 'ARS')]).map((m) => m.key), ['personal#0', 'personal#1']);
});
test('a very cheap country is not a new plan', () => {
  const book = new VariantBook(rates);
  book.learn([row('Fan', 7.99)]);
  assert.deepEqual(book.match([row('Fan', 0.9)]).map((m) => [m.key, m.label]), [['fan#0', 'Fan']]);
  assert.deepEqual(book.match([row('Fan', 79)]).map((m) => m.label), ['Fan (another plan)']);
  assert.equal(book.match([row('Fan', 7.99)])[0].label, 'Fan');
});
test('does not add a period when the name already has one', () => {
  assert.deepEqual(new VariantBook(rates).match([row('Plus Monthly', 10), row('Plus Monthly', 100)]).map((m) => m.label), ['Plus Monthly', 'Plus Monthly']);
});

const urls = (url: string, c: string) => localePattern(url)?.urls(c);
test('rewrites country addresses', () => {
  assert.deepEqual(urls('https://www.ikea.com/nl/nl/p/billy-00263850/', 'DE'), ['https://www.ikea.com/de/de/p/billy-00263850/', 'https://www.ikea.com/de/en/p/billy-00263850/']);
  assert.equal(urls('https://www.spotify.com/br-pt/premium/', 'IN')?.[1], 'https://www.spotify.com/in-en/premium/');
  assert.equal(urls('https://x.com/en-US/shop', 'DE')?.[0], 'https://x.com/de-DE/shop');
  assert.deepEqual(urls('https://x.com/nl/premium', 'PL'), ['https://x.com/pl/premium']);
  assert.deepEqual(urls('https://www.amazon.nl/Echo/dp/B09B8X9RGM?ref=x', 'GB'), ['https://www.amazon.co.uk/dp/B09B8X9RGM']);
  assert.equal(localePattern('https://grok.com/plans'), null);
  assert.equal(localePattern('https://x.com/en/plans'), null);
});
test('reads announced country versions', () => {
  const html = '<link rel="alternate" hreflang="de-DE" href="/de/x"><link rel="alternate" hreflang="en" href="/en/x"><link rel="alternate" hreflang="fr-BE" href="/be-fr"><link rel="alternate" hreflang="nl-BE" href="/be-nl">';
  assert.deepEqual([...announcedVariants(html, 'https://a.com/')], [['DE', 'https://a.com/de/x'], ['BE', 'https://a.com/be-nl']]);
});
test('only tries other national domains for real country domains', () => {
  assert.ok(domainVariants('https://shop.nl/p/1').some((v) => v.url === 'https://shop.de/p/1'));
  assert.deepEqual(domainVariants('https://x.ai/grok'), []);
  assert.deepEqual(domainVariants('https://shop.com/p'), []);
});

const ld = (o: object) => cheerio.load(`<script type="application/ld+json">${JSON.stringify(o)}</script>`);
test('reads published product data', () => {
  assert.equal(structuredPrice(ld({ '@type': 'Product', name: 'A', sku: 1, offers: { price: '49.99', priceCurrency: 'EUR' } }))?.amount, 49.99);
  const many = structuredPrice(ld({ '@graph': [{ '@type': 'Product', name: 'A', offers: [{ price: 20, priceCurrency: 'EUR' }, { price: 10, priceCurrency: 'EUR' }] }] }));
  assert.deepEqual([many?.amount, many?.from], [10, true]);
  assert.equal(structuredPrice(ld({ '@type': 'Product', offers: { price: 0, priceCurrency: 'EUR' } })), null);
});
test('prefers the monthly price over an introductory one', () => {
  assert.equal(visiblePrice(cheerio.load('<h1>Try 3 months for ₱85</h1><p>₱169 / month after</p>'), 'PHP')?.amount, 169);
  assert.equal(visiblePrice(cheerio.load('<p>3 ay ücretsiz, sonra ayda ₺115</p>'), 'TRY')?.amount, 115);
  assert.equal(visiblePrice(cheerio.load('<p>$12.99</p>'), 'EUR'), null);
});
test('never guesses a price on Amazon', () => assert.equal(pagePrice('<p>Free delivery from €10</p>', 'EUR', 'www.amazon.de'), null));
test('compares products', () => {
  assert.equal(productToken('https://www.ikea.com/nl/nl/p/billy-boekenkast-wit-00263850/'), '00263850');
  assert.equal(productToken('https://x.com/plans'), undefined);
  assert.ok(similarNames('BILLY Boekenkast', 'BILLY Bücherregal'));
  assert.ok(!similarNames('Red chair', 'Blue lamp'));
});
test('links a site to its own app and refuses lookalikes', () => {
  const app = (trackName: string, bundleId: string, sellerUrl: string, artistName = 'X') => ({ trackName, trackId: 1, bundleId, sellerUrl, artistName });
  assert.equal(pickApp([app('Grok Bot', 'co.x.sand', 'https://x.ai'), app('Grok', 'ai.x.GrokApp', 'https://spacexsi.com')], 'Grok', 'grok.com')?.trackName, 'Grok');
  assert.equal(pickApp([app('ChatGPT', 'com.openai.chat', 'https://openai.com')], 'Chatgpt', 'chatgpt.com')?.trackName, 'ChatGPT');
  assert.equal(pickApp([app('Tips for Bolshop', 'com.fake.tips', 'https://fake.io')], 'Bolshop', 'bolshop.nl'), undefined);
  assert.equal(siteOf('www.shop.co.uk'), 'shop.co.uk');
});
test('reads a game name from a Steam address', () => {
  assert.equal(steamName('https://store.steampowered.com/app/1086940/Baldurs_Gate_3/'), 'Baldurs Gate 3');
  assert.equal(steamName('https://store.steampowered.com/app/1086940'), '');
});
