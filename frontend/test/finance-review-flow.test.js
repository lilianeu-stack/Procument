import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { statusLabel } from '../src/utils/status.js';

const read = (relative) => readFileSync(new URL(relative, import.meta.url), 'utf8');
const workspace = read('../src/components/portals/PaymentWorkspace.jsx');
const paymentRoutes = read('../../backend/src/routes/payments.js');
const paymentStatus = read('../../backend/src/utils/requisition-status.js');
const exportsService = read('../../backend/src/services/exports.js');

test('Finance opens request details before the review actions', () => {
  const queueView = workspace.indexOf('>View details</ViewButton>');
  const requestDetails = workspace.indexOf('>Request details</h3>');
  const financeReview = workspace.indexOf('>Finance review</h3>');
  assert.ok(queueView >= 0);
  assert.ok(requestDetails > queueView);
  assert.ok(financeReview > requestDetails);
});

test('Finance payment queue shows the HHR requisition instead of payment tracking references', () => {
  assert.match(workspace, /portal === 'finance'\s*\?\s*\['Reference', 'Request title'/);
  assert.match(workspace, /portal === 'finance' \? <>\s*<td className="px-3 py-3 font-bold">\{requisitionDisplayReference\(item\)\}<\/td>\s*<td className="px-3 py-3">\{item\.title \|\| item\.purpose \|\| '—'\}<\/td>/);
});

test('Finance can open the approved emergency payment review list', () => {
  const app = read('../src/App.jsx');
  const paymentRoutes = read('../../backend/src/routes/payments.js');
  assert.match(workspace, /View approved emergency payments/);
  assert.match(workspace, /portalApi\.getFinanceEmergencyPayments\(\)/);
  assert.match(workspace, /Approved emergency payment requests/);
  assert.match(workspace, /item\.displayReference \|\| item\.reference/);
  assert.match(workspace, /financeEmergencyPaymentDetail\.displayReference \|\| financeEmergencyPaymentDetail\.reference/);
  assert.match(workspace, /item\.requestedPaymentMethod/);
  assert.match(workspace, /setFinanceEmergencyPaymentDetail\(item\)/);
  assert.match(workspace, /Emergency requests approved by their assigned approver/);
  assert.doesNotMatch(workspace, />Petty Cash processing</);
  assert.match(paymentRoutes, /FROM payment_requests pr\s+LEFT JOIN users requester/);
  assert.match(paymentRoutes, /JOIN emergency_payment_approval_requests approval\s+ON approval\.payment_request_id = pr\.id AND approval\.status = 'Approved'/);
  assert.match(paymentRoutes, /WHERE pr\.is_emergency = 1\s+ORDER BY pr\.created_at DESC/);
  assert.match(app, /getFinanceEmergencyPayments: \(\) => api\('\/payments\/finance\/emergency-payments'\)/);
});

test('every Finance decision requires a comment and presents the requested actions', () => {
  const reject = workspace.indexOf('>Reject</button>', workspace.indexOf('>Finance review</h3>'));
  const accept = workspace.indexOf('>Accept</button>', reject);
  const requestInformation = workspace.indexOf('>Request more information</button>', accept);

  assert.ok(workspace.includes('Finance comment (required for every decision)'));
  assert.ok(reject >= 0 && accept > reject && requestInformation > accept);
  assert.ok(workspace.includes('disabled={busy || !reason.trim()}'));
  // Approval needs only the comment; the amount is entered with the payment method.
  assert.doesNotMatch(workspace, /Payment amount \(required for Finance review\)/);
  assert.match(workspace, /decision: 'Approved', reason \}/);
  // The amount is only entered for a bank transfer; Petty Cash records it on disbursement.
  assert.match(workspace, /<label className="text-xs font-bold">Payment amount \(\{detail\.currency \|\| 'RWF'\}\)\s*<div className="relative mt-1">\s*<input type="number"/);
  assert.doesNotMatch(workspace, /Payment amount[^]*?Assign Petty Cash officer/);
  assert.match(workspace, /setPaymentMethod\(detail\.id, \{ method: paymentMethod \}\)/);
  assert.match(workspace, /decision: 'Rejected', reason/);
  assert.match(workspace, /decision: 'Returned for Clarification', reason/);
  assert.match(paymentRoutes, /if \(!reason\) return res\.status\(400\)\.json\(\{ message: 'A comment is required for every Finance decision\.'/);
});

test('Finance acceptance uses Accept wording without changing internal status values', () => {
  assert.equal(statusLabel('Finance Approved'), 'Finance Accepted');
  assert.match(workspace, /detail\.financeDecision === 'Approved' \? 'Accepted'/);
  assert.match(workspace, /Finance accepted this request/);
  assert.doesNotMatch(workspace, /Finance approved this request/);
  assert.match(paymentRoutes, /decision === 'Approved' \? 'Finance Approved'/);
  assert.match(paymentStatus, /\[PAYMENT_STATUS\.FINANCE_APPROVED\]: 'Finance Accepted'/);
  assert.match(exportsService, /pr\.status = 'Finance Approved' THEN 'Finance Accepted'/);
  assert.match(exportsService, /pr\.finance_decision = 'Approved' THEN 'Accepted'/);
});

test('Finance detail hides the decision and instruction dates and offers PDF and Excel downloads', () => {
  assert.doesNotMatch(workspace, /label: 'Finance decision date'|label: 'Instruction received'/);
  assert.match(workspace, /<DownloadButton type="paymentRequest" id=\{detail\.id\} format="pdf"/);
  assert.match(workspace, /<DownloadButton type="paymentRequest" id=\{detail\.id\} format="xlsx"/);
  assert.match(workspace, /<PrintButton label="Print" \/>/);
  assert.match(workspace, /exportKey: 'financePayments'/);
  assert.match(workspace, /<ReportToolbar report=\{report\} showDateFilter=\{false\} \/>/);
  // Finance has no All Documents page any more.
  assert.match(workspace, /page === 'All Documents' && portal !== 'finance'/);
  assert.doesNotMatch(workspace, /Supplier invoice amount/);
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
