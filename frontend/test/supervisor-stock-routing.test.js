import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (relative) => readFileSync(new URL(relative, import.meta.url), 'utf8');

const detail = read('../src/components/portals/RequestDetail.jsx');
const app = read('../src/App.jsx');
const provider = read('../src/notifications/NotificationProvider.jsx');
const portal = read('../../backend/src/routes/portal.js');

test('Send to Stock Keeper is enabled only when every live stock line is sufficient', () => {
  assert.match(detail, /const routingStock = requisition\.routingStock \|\| \[\];/);
  assert.match(detail, /const routingProblems = routingStock\.filter\(\(line\) => line\.status !== 'Available'\);/);
  assert.match(detail, /const canSendToStockKeeper = routingStock\.length > 0 && routingProblems\.length === 0;/);
  assert.match(detail, /disabled=\{busy \|\| !canSendToStockKeeper\}/);
  assert.match(detail, /Live stock availability/);
  assert.match(detail, /line\.availableQuantity\} \{line\.itemUnit \|\| line\.unit\}/);
});

test('insufficient or unmatched stock explains the exact shortage and directs the Supervisor to the HOD', () => {
  assert.match(detail, /function routingProblemText\(line\)/);
  assert.match(detail, /requires \$\{line\.quantity\} \$\{unit\}, but only \$\{line\.availableQuantity\} \$\{unit\}/);
  assert.match(detail, /not matched to an inventory item/);
  assert.match(detail, /Unit mismatch/);
  assert.match(detail, /Cannot send this request to Stock Keeper\./);
  assert.match(detail, /Please use <strong>Send to Head of Department<\/strong> for purchasing or stock replenishment\./);
  assert.match(detail, /backgroundColor: '#FEE2E2'/);
  assert.match(detail, /borderColor: '#FCA5A5'/);
  assert.match(detail, /color: '#991B1B'/);
  assert.match(detail, /Send to Head of Department/);
});

test('forwarding waits for the committed API result before closing and relies on global feedback', () => {
  const handlerStart = detail.indexOf('async function confirmForward()');
  const handlerEnd = detail.indexOf('return <Modal', handlerStart);
  const handler = detail.slice(handlerStart, handlerEnd);
  assert.match(handler, /await portalApi\.routeRequest\(requisition\.id, \{ destination, comments: routingComments\.trim\(\) \}\);/);
  assert.match(handler, /setConfirmForwardDestination\(''\);/);
  assert.match(handler, /await onChanged\?\.\(\);/);
  assert.match(handler, /try \{ await onChanged\?\.\(\); \} catch/);
  assert.doesNotMatch(handler, /setNotice\(result/);
  assert.doesNotMatch(handler, /Request sent to Stock Keeper\./);
  assert.match(app, /routeRequest: \(id, payload\) => post\(`\/portal\/supervisor\/requisitions\/\$\{id\}\/route`, payload\)/);
  assert.match(app, /notify\(\{ type: 'success', title: 'Success', message: result\.message/);
  assert.match(provider, /success: \{ label: 'Success'/);
  assert.match(provider, /error: \{ label: 'Operation Failed'/);
  assert.match(provider, /background: '#FEE2E2', border: '#FCA5A5', accent: '#991B1B'/);
});

test('backend revalidates every line under row locks and reports reference-bearing success', () => {
  assert.match(portal, /async function revalidateRoutingStock\(connection, requisitionId, departmentId\)/);
  assert.match(portal, /SELECT quantity FROM items WHERE id = \? FOR UPDATE/);
  assert.match(portal, /const remaining = new Map\(balances\);/);
  assert.match(portal, /remaining\.set\(item\.itemId, available - item\.quantity\);/);
  assert.match(portal, /Cannot send this request to Stock Keeper\. Reason:/);
  assert.match(portal, /Please forward the request to Head of Department\./);
  assert.match(portal, /message: `Request \$\{requisition\.displayReference\} was successfully forwarded to Stock Keeper\.`/);
  assert.match(portal, /stockSummary,/);
  assert.match(portal, /stockShortages/);
  assert.match(portal, /'routed_to_stockkeeper'/);
  assert.match(portal, /store_request_assignments/);
});
