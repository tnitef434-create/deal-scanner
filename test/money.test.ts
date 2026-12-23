import assert from 'node:assert/strict';
import { test } from 'node:test';
import { convert, findPrices, parsePrice } from '../src/core/money.ts';

const cases: [string, string, number, string][] = [
  ['₺1.299,99', 'TRY', 1299.99, 'TRY'], ['149,99 zł', 'PLN', 149.99, 'PLN'], ['1 499,99 zł', 'PLN', 1499.99, 'PLN'], ['₹ 2,900', 'INR', 2900, 'INR'],
  ['₦ 49,900.00', 'NGN', 49900, 'NGN'], ['EGP 1,499.99', 'EGP', 1499.99, 'EGP'], ['R$ 149,90', 'BRL', 149.9, 'BRL'], ['USD 30.00', 'ARS', 30, 'USD'],
  ['$30.00', 'USD', 30, 'USD'], ['$299.00', 'MXN', 299, 'MXN'], ['$44.990', 'CLP', 44990, 'CLP'], ['$30.00', 'EUR', 30, 'USD'], ['399,00 kr', 'SEK', 399, 'SEK'], ['89 kr', 'DKK', 89, 'DKK'],
  ['HUF12,990.00', 'HUF', 12990, 'HUF'], ['Rp 499ribu', 'IDR', 499000, 'IDR'], ['Rp 1,189juta', 'IDR', 1189000, 'IDR'], ['¥4,500', 'JPY', 4500, 'JPY'], ['¥198.00', 'CNY', 198, 'CNY'],
  ['₩44,000', 'KRW', 44000, 'KRW'], ['699.000đ', 'VND', 699000, 'VND'], ['CHF 1’299.00', 'CHF', 1299, 'CHF'], ['€ 5.180,97', 'EUR', 5180.97, 'EUR'], ['KWD 2.250', 'KWD', 2.25, 'KWD'],
  ['٢٩٫٩٩ SAR', 'SAR', 29.99, 'SAR'], ['€1.234.567', 'EUR', 1234567, 'EUR'], ['Rs 15,900', 'PKR', 15900, 'PKR'], ['Rs. 549', 'INR', 549, 'INR'],
];
for (const [text, home, amount, currency] of cases) test(`reads ${text} (${home})`, () => assert.deepEqual(parsePrice(text, home), { amount, currency }));

test('returns nothing for text without a number', () => assert.equal(parsePrice('Free', 'EUR'), null));
test('finds prices in running text', () => {
  assert.deepEqual(findPrices('Now €49,99 was € 60 or 149,99 zł and R$ 20', 'EUR').map((p) => [p.amount, p.currency]), [[49.99, 'EUR'], [60, 'EUR'], [149.99, 'PLN'], [20, 'BRL']]);
});
test('converts through the euro', () => {
  assert.equal(convert(110, 'USD', 'GBP', { EUR: 1, USD: 1.1, GBP: 0.8 }), 80);
  assert.equal(convert(1, 'XXX', 'EUR', { EUR: 1 }), null);
});
