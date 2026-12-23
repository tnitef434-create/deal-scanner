import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assertPublicUrl, isPrivateAddress, parseRobots, robotsAllows } from '../src/core/http.ts';

test('refuses private addresses', () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '192.168.1.1', '172.20.0.1', '169.254.169.254', '0.0.0.0', '::1', 'fd00::1', 'fe80::1', '::ffff:127.0.0.1', '::ffff:7f00:1']) assert.ok(isPrivateAddress(ip), ip);
  for (const ip of ['1.1.1.1', '142.250.1.1', '2606:4700::1111']) assert.ok(!isPrivateAddress(ip), ip);
});
test('refuses links that are not public web pages', () => {
  for (const url of ['file:///etc/passwd', 'http://localhost/', 'http://127.0.0.1/', 'http://2130706433/', 'http://[::1]/', 'http://router.local/', 'http://example.com:8080/', 'ftp://example.com/']) assert.throws(() => assertPublicUrl(url), url);
  assert.equal(assertPublicUrl('https://example.com/a').pathname, '/a');
});
test('follows robots.txt', () => {
  const rules = parseRobots('User-agent: other\nDisallow: /\n\nUser-agent: *\nDisallow: /api/*\nDisallow: */search?*\nAllow: /api/public\nDisallow: /x$');
  assert.equal(robotsAllows(rules, '/shop'), true);
  assert.equal(robotsAllows(rules, '/api/a'), false);
  assert.equal(robotsAllows(rules, '/api/public/1'), true);
  assert.equal(robotsAllows(rules, '/nl/search?q=1'), false);
  assert.equal(robotsAllows(rules, '/x'), false);
  assert.equal(robotsAllows(rules, '/xy'), true);
  assert.equal(robotsAllows(parseRobots('User-agent: DealScanner\nDisallow: /\nUser-agent: *\nAllow: /'), '/'), false);
});
