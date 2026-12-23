import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Limiter } from '../src/core/limits.ts';

test('limits each visitor separately and recovers', () => {
  const limit = new Limiter(2, 1000);
  assert.deepEqual([limit.take('a', 0), limit.take('a', 10), limit.take('a', 20), limit.take('b', 20)], [true, true, false, true]);
  assert.equal(limit.take('a', 1005), true);
});
