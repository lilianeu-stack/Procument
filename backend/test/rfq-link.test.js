import assert from 'node:assert/strict';
import test from 'node:test';
import { createRfqToken, hashRfqToken, parseRfqToken } from '../src/utils/rfq-link.js';
import { createRfqSharedToken, parseRfqSharedToken } from '../src/utils/rfq-shared-link.js';

test('RFQ links are reused for the same supplier and remain unique per supplier', () => {
  const previousSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = 'rfq-link-test-secret';
  try {
    const first = createRfqToken(42, 7);
    const retry = createRfqToken(42, 7);
    const otherSupplier = createRfqToken(42, 8);

    assert.equal(retry, first);
    assert.equal(hashRfqToken(retry), hashRfqToken(first));
    assert.notEqual(otherSupplier, first);
    assert.deepEqual(parseRfqToken(first), { rfqId: 42, supplierId: 7 });
  } finally {
    if (previousSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = previousSecret;
  }
});

test('one shared RFQ link is stable and bound to its RFQ', () => {
  const previousSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = 'rfq-link-test-secret';
  try {
    const first = createRfqSharedToken(42);
    const retry = createRfqSharedToken(42);

    assert.equal(first, retry);
    assert.equal(parseRfqSharedToken(first), 42);
    assert.equal(parseRfqSharedToken(createRfqSharedToken(43)), 43);
    assert.equal(parseRfqSharedToken(`${first.slice(0, -1)}x`), null);
  } finally {
    if (previousSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = previousSecret;
  }
});
