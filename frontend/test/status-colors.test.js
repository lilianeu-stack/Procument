import { test } from 'node:test';
import assert from 'node:assert/strict';
import { badgeTone, statusTone } from '../src/utils/status.js';

test('shared status badges distinguish completed, pending, and rejected states', () => {
  assert.match(badgeTone(statusTone('Payment Completed')), /bg-emerald-50/);
  assert.match(badgeTone(statusTone('Pending HOD Review')), /bg-amber-50/);
  assert.match(badgeTone(statusTone('Rejected by Supervisor')), /bg-red-50/);
});
