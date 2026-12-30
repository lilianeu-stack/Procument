import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseSupervisorStockRequest,
  supervisorStockRequestStatus
} from '../src/services/supervisor-stock-request.js';

test('supervisor stock requests require a valid item, quantity, purpose, destination, and idempotency key', () => {
  const parsed = parseSupervisorStockRequest({
    itemId: '12',
    quantity: '3',
    purpose: 'Workshop materials',
    destination: 'Maintenance store',
    comments: 'Needed this week.',
    idempotencyKey: 'request-key-123456'
  });
  assert.equal(parsed.error, undefined);
  assert.equal(parsed.input.quantity, 3);
  assert.equal(parsed.input.itemId, 12);

  for (const body of [
    { itemId: 12, quantity: 0, purpose: 'Use', destination: 'Room 1', idempotencyKey: 'request-key-123456' },
    { itemId: 12, quantity: 1, purpose: '', destination: 'Room 1', idempotencyKey: 'request-key-123456' },
    { itemId: 12, quantity: 1, purpose: 'Use', destination: '', idempotencyKey: 'request-key-123456' },
    { itemId: 12, quantity: 1, purpose: 'Use', destination: 'Room 1', idempotencyKey: 'short' }
  ]) {
    assert.ok(parseSupervisorStockRequest(body).error);
  }
});

test('stock request status reflects keeper clarification, partial acceptance, issue, and completion', () => {
  assert.equal(supervisorStockRequestStatus({
    requestStatus: 'Approved', stockkeeperDecision: 'Pending'
  }), 'Sent to Stock Keeper');
  assert.equal(supervisorStockRequestStatus({
    requestStatus: 'Pending', stockkeeperDecision: 'Clarification'
  }), 'Returned for Clarification');
  assert.equal(supervisorStockRequestStatus({
    requestStatus: 'Approved', stockkeeperDecision: 'Accepted',
    requestedQuantity: 8, acceptedQuantity: 5, issuedQuantity: 0
  }), 'Partially Accepted');
  assert.equal(supervisorStockRequestStatus({
    requestStatus: 'Approved', stockkeeperDecision: 'Accepted',
    requestedQuantity: 8, acceptedQuantity: 8, issuedQuantity: 3
  }), 'Partially Fulfilled');
  assert.equal(supervisorStockRequestStatus({
    requestStatus: 'Issued', stockkeeperDecision: 'Accepted',
    requestedQuantity: 8, acceptedQuantity: 8, issuedQuantity: 8
  }), 'Completed');
});
