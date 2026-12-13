import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (relative) => readFileSync(new URL(relative, import.meta.url), 'utf8');

test('the Head of Department approves purchase orders from a PO Approvals page and approved orders go to the supplier', () => {
  const routes = read('../../backend/src/routes/purchase-order-approvals.js');
  const pricing = read('../../backend/src/routes/purchase-order-pricing.js');
  const workflows = read('../../backend/src/routes/workflows.js');
  const app = read('../src/App.jsx');
  const page = read('../src/components/portals/PurchaseOrderApprovalsPage.jsx');
  const access = read('../src/utils/access.js');

  assert.match(routes, /router\.get\('\/purchase-order-approvals\/mine\/list', authenticate, allowRoles\(\.\.\.approverRoles\)/);
  assert.match(routes, /router\.post\('\/purchase-order-approvals\/mine\/:id\/decision', authenticate/);
  assert.match(routes, /body\.supplierDelivery = await autoSendToSupplier\(fresh\);/);
  assert.match(pricing, /export async function sendApprovedPurchaseOrderToSupplier\(/);
  assert.match(workflows, /#\/hod\/PO%20Approvals\?approval=\$\{Number\(inserted\.insertId\)\}/);
  assert.match(app, /getMyPoApprovals: \(\) => api\('\/purchase-order-approvals\/mine\/list'\)/);
  assert.match(app, /portal === 'hod' && activePage === 'PO Approvals'/);
  assert.match(access, /'PO Approvals': \[\['review', 'Requisition'\]\]/);
  assert.match(page, /decideMyPoApproval\(detail\.id, \{/);
  assert.match(page, /useSavedSignature\(\)/);
});
