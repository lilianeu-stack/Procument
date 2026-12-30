import { test } from 'node:test';
import assert from 'node:assert/strict';
import { badgeTone, paymentDocumentStatus, statusLabel, statusTone } from '../src/utils/status.js';

test('shared status badges distinguish completed, pending, and rejected states', () => {
  assert.match(badgeTone(statusTone('Finance Approved')), /bg-emerald-50/);
  assert.match(badgeTone(statusTone('Payment Completed')), /bg-emerald-50/);
  assert.match(badgeTone(statusTone('Pending HOD Review')), /bg-amber-50/);
  assert.match(badgeTone(statusTone('Rejected by Supervisor')), /bg-red-50/);
});

test('payment documents show completed after Finance approval', () => {
  assert.equal(paymentDocumentStatus('Finance Approved'), 'Completed');
  assert.equal(paymentDocumentStatus('Partially Paid'), 'Pending');
  assert.equal(paymentDocumentStatus(undefined), 'Pending');
  assert.equal(paymentDocumentStatus('Payment Completed'), 'Completed');
});

test('accepted request outcomes use one concise status label', () => {
  for (const status of [
    'Approved', 'Approved by Supervisor', 'HOD Approved - Sent to Procurement',
    'HOD Approved - Sent to Finance', 'Procurement Approved', 'Finance Approved',
    'Completed', 'Payment Completed', 'Under Procurement Review'
  ]) {
    assert.equal(statusLabel(status), 'Accepted', status);
  }
});
