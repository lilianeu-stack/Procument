import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (relative) => readFileSync(new URL(relative, import.meta.url), 'utf8').replace(/\r\n/g, '\n');

const detail = read('../src/components/portals/RequestDetail.jsx');
const create = read('../src/components/portals/CreatePurchaseRequest.jsx');
const stockkeeper = read('../src/components/portals/StockKeeperSupervisorRequests.jsx');
const app = read('../src/App.jsx');
const provider = read('../src/notifications/NotificationProvider.jsx');
const status = read('../src/utils/status.js');
const portal = read('../../backend/src/routes/portal.js');
const stockkeeperRoutes = read('../../backend/src/routes/stockkeeper.js');

test('Send to Stock Keeper is never blocked by stock availability or catalogue matching', () => {
  assert.match(detail, /const routingStock = requisition\.routingStock \|\| \[\];/);
  assert.doesNotMatch(detail, /canSendToStockKeeper/);
  assert.doesNotMatch(detail, /routingProblems/);
  assert.doesNotMatch(detail, /Cannot send this request to Stock Keeper\./);
  const forwardStart = detail.indexOf('Send to Stock Keeper');
  assert.ok(forwardStart > -1);
  assert.doesNotMatch(detail, /disabled=\{busy \|\| !canSendToStockKeeper\}/);
  assert.match(detail, /disabled=\{busy \|\| normalizeRequestType\(requisition\.requestType\) === 'SERVICE'\}/);
  assert.match(detail, /onClick=\{\(\) => setConfirmForwardDestination\('Stock Keeper'\)\}/);
  assert.match(detail, /Send every request to the Stock Keeper for physical stock verification/);
  // Supervisors rely on the Stock Keeper's verification; no live stock table is shown.
  assert.doesNotMatch(detail, /Live stock availability/);
});

test('the routing confirmation waits for the committed API result and relies on global feedback', () => {
  const handlerStart = detail.indexOf('async function confirmForward()');
  const handlerEnd = detail.indexOf('return <Modal', handlerStart);
  const handler = detail.slice(handlerStart, handlerEnd);
  assert.match(handler, /await portalApi\.routeRequest\(requisition\.id, \{ destination, comments: routingComments\.trim\(\) \}\);/);
  assert.match(handler, /setConfirmForwardDestination\(''\);/);
  assert.match(handler, /await onChanged\?\.\(\);/);
  assert.match(handler, /try \{ await onChanged\?\.\(\); \} catch/);
  assert.doesNotMatch(handler, /setNotice\(result/);
  assert.match(app, /routeRequest: \(id, payload\) => post\(`\/portal\/supervisor\/requisitions\/\$\{id\}\/route`, payload\)/);
  assert.match(app, /notify\(\{ type: 'success', title: 'Success', message: result\.message/);
  assert.match(provider, /success: \{ label: 'Success'/);
  assert.match(provider, /error: \{ label: 'Error'/);
  assert.match(provider, /background: '#FEF2F2', border: '#FCA5A5', accent: '#000000'/);
  assert.match(provider, /warning: \{ label: 'Warning'/);
});

test('the Supervisor can see verification results and answer a clarification request', () => {
  assert.match(detail, /const stockVerifications = requisition\.stockVerifications \|\| \[\];/);
  assert.match(detail, /const latestVerification = stockVerifications\[0\] \|\| null;/);
  assert.match(detail, /const awaitingClarification = latestVerification\?\.outcome === 'Clarification Requested'/);
  assert.match(detail, /Stock Keeper verification/);
  assert.match(detail, /verification\.verifiedByName \|\| 'Stock Keeper'/);
  assert.match(detail, /line\.requestedQuantity/);
  assert.match(detail, /line\.availableQuantity/);
  assert.match(detail, /line\.suppliedQuantity/);
  assert.match(detail, /line\.unavailableQuantity/);
  assert.match(detail, /respondToStockVerification\(requisition\.id, latestVerification\.id/);
  assert.match(app, /respondToStockVerification: \(id, verificationId, payload\) =>/);
  assert.match(detail, /forwardStockShortfall\(requisition\.id/);
  assert.match(app, /forwardStockShortfall: \(id, payload\) =>/);
});

test('the Stock Keeper verification UI captures all four outcomes and item quantities', () => {
  assert.match(stockkeeper, /function openVerification\(group\)/);
  assert.match(stockkeeper, /Verify Stock/);
  assert.match(stockkeeper, /Fully Available/);
  assert.match(stockkeeper, /Partially Available/);
  assert.match(stockkeeper, /Not Available/);
  assert.match(stockkeeper, /Clarification Requested/);
  assert.match(stockkeeper, /submitStockVerification\(verification\.requestId/);
  assert.match(app, /submitStockVerification: \(id, payload\) => post\(`\/portal\/stockkeeper\/routed-requests\/\$\{id\}\/verification`, payload\)/);
  assert.match(stockkeeper, /entry\.supervisorResponse/);
});

test('backend forwards regardless of availability and records a stock snapshot', () => {
  assert.match(portal, /async function snapshotRoutingStock\(connection, requisitionId, departmentId\)/);
  assert.doesNotMatch(portal, /revalidateRoutingStock/);
  assert.doesNotMatch(portal, /Cannot send this request to Stock Keeper\. Reason:/);
  assert.match(portal, /message: `Request \$\{requisition\.displayReference\} successfully sent to Stock Keeper for stock verification\.`/);
  assert.match(portal, /stockSnapshot: requestItems\.map/);
  assert.match(portal, /'routed_to_stockkeeper'/);
  assert.match(portal, /store_request_assignments/);
  assert.match(portal, /AWAITING_STOCK_VERIFICATION/);
});

test('backend persists verification, prevents duplicates, and never reduces stock', () => {
  assert.match(stockkeeperRoutes, /router\.post\('\/routed-requests\/:id\/verification'/);
  assert.match(stockkeeperRoutes, /INSERT INTO stock_verifications/);
  assert.match(stockkeeperRoutes, /INSERT INTO stock_verification_items/);
  assert.match(stockkeeperRoutes, /A stock verification has already been submitted for this request\./);
  assert.match(stockkeeperRoutes, /UPDATE store_request_items SET accepted_quantity = \?/);
  assert.match(stockkeeperRoutes, /stock_verified/);
  assert.match(stockkeeperRoutes, /stock_verification_clarification_requested/);
  assert.doesNotMatch(stockkeeperRoutes, /UPDATE items SET quantity = quantity -/);
});

test('new stock verification statuses have labels and tones', () => {
  for (const label of ['Awaiting Stock Verification', 'Stock Fully Available', 'Stock Partially Available', 'Stock Not Available', 'Clarification Requested']) {
    assert.match(status, new RegExp(`'${label}'`));
  }
  assert.match(status, /'Stock Fully Available': 'emerald'/);
  assert.match(status, /'Stock Not Available': 'red'/);
});

test('the creation form requires a destination and sends it with the request', () => {
  assert.match(create, /Send this request to \*/);
  assert.match(create, /Send to Stock Keeper/);
  assert.match(create, /Send to Head of Department/);
  assert.match(create, /Choose where to send this request: Stock Keeper or Head of Department\./);
  assert.match(create, /destination: destination \|\| undefined/);
  assert.match(create, /submitRequesterRequest\(editingId, \{ destination: destination \|\| undefined \}\)/);
  assert.match(create, /Request is delivered only to the portal you select|request is delivered only to the portal you select/i);
  assert.match(create, /label="Send this request to"/);
});

test('the Supervisor direct-destination flow delivers to exactly one recipient', () => {
  assert.match(portal, /requested_destination/);
  assert.match(portal, /function normalizeRouteDestination/);
  assert.match(portal, /async function routeRequisition\(connection, requisition, req, destination, comments = ''\)/);
  assert.match(portal, /Choose Stock Keeper or Head of Department as the request destination\./);
  assert.match(portal, /if \(selfReviewed && requisition\.status === REQUISITION_STATUS\.DRAFT && !requestedDestination\)/);
  assert.match(portal, /const routeDestination = requestedDestination/);
  assert.match(portal, /return routeRequisition\(connection, routed, req, routeDestination, ''\);/);
});
