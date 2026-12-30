import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  grnStockkeeperLineStatus, parseGrnStockkeeperDecision
} from '../src/services/grn-stockkeeper.js';

test('GRN Stock Keeper acceptance validates whole-number quantities and preserves partial balances', () => {
  const parsed = parseGrnStockkeeperDecision({
    action: 'accept',
    idempotencyKey: 'grn-receive-request-001',
    lines: [{ lineId: 7, acceptedQuantity: 4, rejectedQuantity: 1 }]
  });
  assert.equal(parsed.action, 'Accept');
  assert.equal(parsed.lines[0].acceptedQuantity, 4);
  assert.equal(grnStockkeeperLineStatus(10, 4, 1), 'Partially accepted');
  assert.equal(grnStockkeeperLineStatus(10, 8, 2), 'Accepted');
});

test('GRN rejection and clarification require reasons and cannot carry stock quantities', () => {
  assert.throws(
    () => parseGrnStockkeeperDecision({
      action: 'reject', idempotencyKey: 'grn-receive-request-002',
      lines: [{ lineId: 7 }]
    }),
    /reason/
  );
  assert.throws(
    () => parseGrnStockkeeperDecision({
      action: 'clarification', idempotencyKey: 'grn-receive-request-003',
      comments: 'Need supplier note.', lines: [{ lineId: 7, acceptedQuantity: 1 }]
    }),
    /only be recorded/
  );
});

test('GRN physical receipt rejects invalid, duplicate, or zero-quantity acceptance lines', () => {
  const key = 'grn-receive-request-004';
  assert.throws(() => parseGrnStockkeeperDecision({
    action: 'accept', idempotencyKey: key,
    lines: [{ lineId: 7, acceptedQuantity: 1.5 }]
  }), /whole numbers/);
  assert.throws(() => parseGrnStockkeeperDecision({
    action: 'accept', idempotencyKey: key,
    lines: [{ lineId: 7, acceptedQuantity: 1 }, { lineId: 7, acceptedQuantity: 2 }]
  }), /included only once/);
  assert.throws(() => parseGrnStockkeeperDecision({
    action: 'accept', idempotencyKey: key,
    lines: [{ lineId: 7 }]
  }), /physically received/);
});
