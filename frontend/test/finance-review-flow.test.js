import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (relative) => readFileSync(new URL(relative, import.meta.url), 'utf8');
const workspace = read('../src/components/portals/PaymentWorkspace.jsx');
const paymentRoutes = read('../../backend/src/routes/payments.js');

test('Finance opens request details before the review actions', () => {
  const queueView = workspace.indexOf('>View details</button>');
  const requestDetails = workspace.indexOf('>Request details</h3>');
  const financeReview = workspace.indexOf('>Finance review</h3>');
  assert.ok(queueView >= 0);
  assert.ok(requestDetails > queueView);
  assert.ok(financeReview > requestDetails);
});

test('every Finance decision requires a comment and presents the requested actions', () => {
  const reject = workspace.indexOf('>Reject</button>', workspace.indexOf('>Finance review</h3>'));
  const approve = workspace.indexOf('>Approve</button>', reject);
  const requestInformation = workspace.indexOf('>Request more information</button>', approve);

  assert.ok(workspace.includes('Finance comment (required for every decision)'));
  assert.ok(reject >= 0 && approve > reject && requestInformation > approve);
  assert.ok(workspace.includes('disabled={busy || !reason.trim()}'));
  assert.match(workspace, /disabled=\{busy \|\| !reason\.trim\(\) \|\| !amount\.trim\(\)/);
  assert.match(workspace, /decision: 'Approved', reason, amount/);
  assert.match(workspace, /decision: 'Rejected', reason/);
  assert.match(workspace, /decision: 'Returned for Clarification', reason/);
  assert.match(paymentRoutes, /if \(!reason\) return res\.status\(400\)\.json\(\{ message: 'A comment is required for every Finance decision\.'/);
});

test('Finance must continue before selecting a payment method and sending to Petty Cash', () => {
  assert.ok(workspace.includes("detail.status === 'Finance Approved' && financeStep === 'next'"));
  assert.ok(workspace.includes(">Next</button>"));
  assert.ok(workspace.includes("detail.status === 'Finance Approved' && financeStep === 'payment'"));
  assert.ok(workspace.includes('<option>Petty Cash</option>'));
  const saveMethod = workspace.indexOf('await portalApi.setPaymentMethod(detail.id, { method: paymentMethod })');
  const forward = workspace.indexOf('await portalApi.forwardPaymentToPettyCash(detail.id, assignedUserId)');
  assert.ok(saveMethod >= 0 && forward > saveMethod);
  assert.ok(workspace.includes('>Send to Petty Cash</button>'));
});
