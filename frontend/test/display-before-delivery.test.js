import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ROLE_NAVIGATION } from '../src/utils/roleNavigation.js';

const read = (relative) => readFileSync(new URL(relative, import.meta.url), 'utf8');
const app = read('../src/App.jsx');
const sidebar = read('../src/components/portals/StockKeeperSidebar.jsx');
const page = read('../src/components/portals/StockKeeperDisplayBeforeDelivery.jsx');

test('Stock Keeper sidebar displays the required Display Before Delivery label', () => {
  const access = read('../src/utils/access.js');
  assert.match(access, /'Display before delivery'/);
  const displayLink = ROLE_NAVIGATION.storekeeper[0].links.find(({ name }) => name === 'Display before delivery');
  assert.equal(displayLink.label, 'Display Before Delivery');
  assert.match(sidebar, /roleNavigationGroupsForUser/);
});

test('App wires the pre-delivery page and its scoped API methods', () => {
  assert.match(app, /import StockKeeperDisplayBeforeDelivery from '\.\/components\/portals\/StockKeeperDisplayBeforeDelivery\.jsx'/);
  assert.match(app, /activePage === 'Display before delivery'/);
  assert.match(app, /getPurchaseOrderDeliveries: \(params = \{\}\) => api\(`\/portal\/stockkeeper\/deliveries\$\{toQuery\(params\)\}`\)/);
  assert.match(app, /acceptPurchaseOrderDelivery: async/);
  assert.match(app, /rejectPurchaseOrderDelivery: async/);
  assert.match(app, /\/deliveries\/\$\{id\}\/accept/);
  assert.match(app, /\/deliveries\/\$\{id\}\/reject/);
});

test('pre-delivery UI offers acknowledgement and reject only for pending items', () => {
  assert.match(page, /label: 'Awaiting decision'/);
  assert.match(page, /row\.status === 'Pending'/);
  assert.match(page, /openDecision\(row, 'accept'\)/);
  assert.match(page, /openDecision\(row, 'reject'\)/);
  assert.match(page, /portalApi\.acceptPurchaseOrderDelivery\(decision\.row\.id/);
  assert.match(page, /portalApi\.rejectPurchaseOrderDelivery\(decision\.row\.id/);
  assert.match(page, /decision\.type === 'reject' && !trimmed/);
  assert.match(page, /Acknowledging confirms that you will process this delivery/);
  assert.match(page, /Stock balances will change only after the items have physically arrived/);
});

test('pre-delivery queue shows the physical receipt and assigned delivery details', () => {
  assert.match(page, />Stock receipt</);
  assert.match(page, /row\.lastReceiptReference/);
  assert.match(page, /Physical receipt recorded/);
  assert.match(page, /row\.assignedStockkeeper/);
  assert.match(page, /row\.deliveryLocation/);
});

test('pre-delivery status buttons have no page heading above them', () => {
  assert.doesNotMatch(page, /<PageHeader/);
  assert.doesNotMatch(page, /Storekeeper pre-delivery queue/);
  assert.doesNotMatch(page, /Items from purchase orders that have been sent to a supplier/);
  for (const label of ['Awaiting decision', 'Acknowledged', 'Rejected', 'Partially received', 'Received', 'All items']) {
    assert.match(page, new RegExp(`label: '${label}'`), `${label} button must remain`);
  }
});
