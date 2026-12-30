import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { abilityForPermissions, hasPermission, loadAuthorization } from '../src/lib/authorization.js';
import { enforceApiPermission, hasApiPermission, permissionsForApiRequest } from '../src/lib/route-permissions.js';
import { rolePermissions } from '../src/seeds/role_permissions.js';
import { permissions } from '../src/seeds/permissions.js';
import { hasInternalConferencingPermission } from '../src/lib/conference-access.js';

test('authorization unions permissions across all assigned roles', async () => {
  const roleRows = [
    { role: 'admin', actionSlug: 'manage_settings', action: 'manage', subject: 'Settings', ownUserOnly: 0 },
    { role: 'requestor', actionSlug: 'read_profile', action: 'read', subject: 'User', ownUserOnly: 1 }
  ];
  const database = {
    execute: async (query) => query.includes('FROM user_permissions')
      ? [[]]
      : [roleRows]
  };
  const authorization = await loadAuthorization(database, 7);
  const ability = abilityForPermissions(authorization.permissions, 7);

  assert.deepEqual(authorization.roles, ['admin', 'requestor']);
  assert.deepEqual(authorization.directPermissionSlugs, []);
  assert.equal(ability.can('manage', 'Settings'), true);
  assert.equal(hasPermission(ability, 'read', 'User', { id: 7 }), true);
  assert.equal(hasPermission(ability, 'read', 'User', { id: 8 }), false);
});

test('authorization adds direct user permissions on top of role permissions', async () => {
  const roleRows = [
    { role: 'requestor', actionSlug: 'read_profile', action: 'read', subject: 'User', ownUserOnly: 1 }
  ];
  const directRows = [
    { actionSlug: 'read_payments', action: 'read', subject: 'Payment', ownUserOnly: 0 }
  ];
  const database = {
    execute: async (query) => query.includes('FROM user_permissions')
      ? [directRows]
      : [roleRows]
  };
  const authorization = await loadAuthorization(database, 9);
  const ability = abilityForPermissions(authorization.permissions, 9);

  assert.deepEqual(authorization.roles, ['requestor']);
  assert.deepEqual(authorization.directPermissionSlugs, ['read_payments']);
  assert.equal(ability.can('read', 'Payment'), true);
  assert.equal(ability.can('read', 'User'), true);
});

test('authorization does not restore a primary role excluded from explicit role assignments', async () => {
  let rows = [
    { role: 'custom_reader', actionSlug: 'read_inventory', action: 'read', subject: 'Inventory', ownUserOnly: 0 }
  ];
  const database = {
    execute: async (query, params) => {
      if (query.includes('FROM user_permissions')) return [[]];
      if (query.startsWith('SELECT DISTINCT')) return [rows];
      throw new Error(`Unexpected query: ${query}`);
    }
  };

  const authorization = await loadAuthorization(database, 12, 'requestor');
  assert.deepEqual(authorization.roles, ['custom_reader']);
  assert.deepEqual(
    authorization.permissions.map(({ actionSlug }) => actionSlug).sort(),
    ['read_inventory']
  );
});

test('authorization backfills the primary role only when no role assignments exist', async () => {
  let rows = [];
  const database = {
    execute: async (query, params) => {
      if (query.includes('FROM user_permissions')) return [[]];
      if (query.startsWith('SELECT DISTINCT')) return [rows];
      if (query.startsWith('INSERT IGNORE INTO user_roles')) {
        rows = [{
          role: params[1], actionSlug: 'read_requisitions', action: 'read',
          subject: 'Requisition', ownUserOnly: 1
        }];
        return [{ affectedRows: 1 }];
      }
      throw new Error(`Unexpected query: ${query}`);
    }
  };
  const authorization = await loadAuthorization(database, 12, 'requestor');
  assert.deepEqual(authorization.roles, ['requestor']);
});

test('API permission checks enforce feature and data-scope boundaries', () => {
  const dashboardRules = permissionsForApiRequest('GET', '/dashboard');
  const inventoryRules = permissionsForApiRequest('GET', '/inventory');
  const purchaseOrderDecisionRules = permissionsForApiRequest('PATCH', '/purchase-orders/3/decision');
  const requisitionRules = permissionsForApiRequest('GET', '/requisitions');
  const requesterCreateRules = permissionsForApiRequest('POST', '/requisitions');
  const supervisorGrnReadRules = permissionsForApiRequest('GET', '/portal/supervisor/goods-receipts');
  const supervisorGrnSignRules = permissionsForApiRequest('POST', '/portal/supervisor/goods-receipts/42/signature');

  assert.equal(hasApiPermission([
    { action: 'read', subject: 'Requisition', ownUserOnly: true }
  ], dashboardRules), false);
  assert.equal(hasApiPermission([
    { action: 'read', subject: 'Inventory', ownUserOnly: false }
  ], inventoryRules), true);
  assert.equal(hasApiPermission([
    { action: 'manage', subject: 'PurchaseOrder', ownUserOnly: false }
  ], purchaseOrderDecisionRules), false);
  assert.equal(hasApiPermission([
    { action: 'approve', subject: 'PurchaseOrderApproval', ownUserOnly: false }
  ], purchaseOrderDecisionRules), true);
  assert.equal(hasApiPermission([
    { action: 'review', subject: 'Requisition', ownUserOnly: false }
  ], requisitionRules), false);
  assert.equal(hasApiPermission([
    { action: 'review', subject: 'ProcurementRequest', ownUserOnly: false }
  ], requisitionRules), true);
  assert.equal(hasApiPermission([
    { action: 'read', subject: 'Requisition', ownUserOnly: true }
  ], requisitionRules), false);
  assert.equal(hasApiPermission([
    { action: 'create', subject: 'Requisition', ownUserOnly: true }
  ], requesterCreateRules), true);
  assert.equal(hasApiPermission([
    { action: 'review', subject: 'GoodsReceipt', ownUserOnly: false }
  ], supervisorGrnReadRules), true);
  assert.equal(hasApiPermission([
    { action: 'review', subject: 'GoodsReceipt', ownUserOnly: false }
  ], supervisorGrnSignRules), true);
  assert.equal(hasApiPermission([
    { action: 'review', subject: 'Requisition', ownUserOnly: false }
  ], supervisorGrnSignRules), false);
});

test('central Stock Management requires an explicit grant without blocking scoped stock workflows', () => {
  const stockManagementRules = permissionsForApiRequest('GET', '/stock-management/overview');
  const stockTransactionRules = permissionsForApiRequest('POST', '/stock-management/sub-stocks/12/stock-out');
  const supervisorStockRules = permissionsForApiRequest('GET', '/portal/supervisor/stock');
  const stockKeeperReadRules = permissionsForApiRequest('GET', '/portal/stockkeeper/items');
  const stockKeeperWriteRules = permissionsForApiRequest('POST', '/portal/stockkeeper/items');
  const manager = [{ action: 'manage', subject: 'Stock Management', ownUserOnly: false }];
  const inventoryReader = [{ action: 'read', subject: 'Inventory', ownUserOnly: false }];
  const inventoryManager = [{ action: 'manage', subject: 'Inventory', ownUserOnly: false }];

  assert.equal(hasApiPermission([], stockManagementRules), false);
  assert.equal(hasApiPermission([], stockTransactionRules), false);
  assert.equal(hasApiPermission(inventoryReader, stockManagementRules), true);
  assert.equal(hasApiPermission(inventoryReader, stockTransactionRules), false);
  assert.equal(hasApiPermission(manager, stockManagementRules), true);
  assert.equal(hasApiPermission(manager, stockTransactionRules), true);
  assert.equal(hasApiPermission(inventoryReader, supervisorStockRules), true);
  assert.equal(hasApiPermission(inventoryReader, stockKeeperReadRules), true);
  assert.equal(hasApiPermission(inventoryReader, stockKeeperWriteRules), false);
  assert.equal(hasApiPermission(inventoryManager, stockKeeperWriteRules), true);
  assert.equal(Object.values(rolePermissions).flat().includes('manage_stock_management'), false);

  const request = (permissions) => ({
    method: 'GET', path: '/stock-management/overview',
    user: { permissions }
  });
  const errors = [];
  enforceApiPermission(request([]), {}, (error) => errors.push(error));
  assert.equal(errors.at(-1)?.status, 403);

  const authorized = request(manager);
  let continued = false;
  enforceApiPermission(authorized, {}, (error) => {
    assert.equal(error, undefined);
    continued = true;
  });
  assert.equal(continued, true);
  assert.equal(authorized.permissionAuthorized, true);

  const scopedStockkeeper = {
    method: 'GET', path: '/portal/stockkeeper/items',
    user: { permissions: inventoryReader }
  };
  let stockkeeperContinued = false;
  enforceApiPermission(scopedStockkeeper, {}, (error) => {
    assert.equal(error, undefined);
    stockkeeperContinued = true;
  });
  assert.equal(stockkeeperContinued, true);

  const unrelated = { method: 'GET', path: '/dashboard', user: { permissions: [] } };
  assert.doesNotThrow(() => enforceApiPermission(unrelated, {}, () => {}));
});

test('Procurement inventory reads are allowed while Stock Management mutations remain forbidden', () => {
  const inventoryReader = [{ action: 'read', subject: 'Inventory', ownUserOnly: false }];
  const manager = [{ action: 'manage', subject: 'Stock Management', ownUserOnly: false }];
  const readRoutes = [
    '/stock-management/overview',
    '/stock-management/sub-stocks/12/items',
    '/stock-management/sub-stocks/12/movements'
  ];
  for (const path of readRoutes) {
    assert.equal(hasApiPermission(inventoryReader, permissionsForApiRequest('GET', path)), true, path);
    assert.equal(hasApiPermission(inventoryReader, permissionsForApiRequest('POST', path)), false, path);
  }
  for (const path of [
    '/stock-management/options',
    '/stock-management/sub-stocks/12/issue-requests',
    '/stock-management/sub-stocks',
    '/stock-management/sub-stocks/12/stock-in',
    '/stock-management/sub-stocks/12/stock-out',
    '/stock-management/transfers'
  ]) {
    assert.equal(hasApiPermission(inventoryReader, permissionsForApiRequest('GET', path)), false, path);
    assert.equal(hasApiPermission(inventoryReader, permissionsForApiRequest('POST', path)), false, path);
    assert.equal(hasApiPermission(manager, permissionsForApiRequest('GET', path)), true, path);
  }
  assert.equal(hasApiPermission(manager, permissionsForApiRequest('POST', '/stock-management/sub-stocks/12/stock-in')), true);
});

test('Procurement-only accounts receive 403 for direct inventory mutation API requests', () => {
  for (const [method, path] of [
    ['POST', '/inventory/items'],
    ['PATCH', '/inventory/items/12'],
    ['POST', '/stock-management/sub-stocks/12/stock-in'],
    ['POST', '/stock-management/sub-stocks/12/stock-out'],
    ['POST', '/portal/stockkeeper/transactions/stock-in']
  ]) {
    let responseError;
    enforceApiPermission({
      method, path,
      user: {
        role: 'procurement', roles: ['procurement'],
        permissions: [
          { action: 'manage', subject: 'Inventory', ownUserOnly: false },
          { action: 'manage', subject: 'Stock Management', ownUserOnly: false }
        ]
      }
    }, {}, (error) => { responseError = error; });
    assert.equal(responseError?.status, 403, `${method} ${path}`);
  }
});

test('GRN submission and Stock Keeper receipt decisions require backend inventory permissions', () => {
  const submitRules = permissionsForApiRequest('POST', '/goods-receipts/42/send-to-stockkeeper');
  const pendingRules = permissionsForApiRequest('GET', '/portal/stockkeeper/pending-grns');
  const decisionRules = permissionsForApiRequest('POST', '/portal/stockkeeper/pending-grns/42/decision');
  const inventoryReader = [{ action: 'read', subject: 'Inventory', ownUserOnly: false }];
  const inventoryManager = [{ action: 'manage', subject: 'Inventory', ownUserOnly: false }];
  const receiptManager = [{ action: 'manage', subject: 'GoodsReceipt', ownUserOnly: false }];

  assert.equal(hasApiPermission([], submitRules), false);
  assert.equal(hasApiPermission(receiptManager, submitRules), true);
  assert.equal(hasApiPermission(inventoryManager, submitRules), false);
  assert.equal(hasApiPermission(inventoryReader, pendingRules), true);
  assert.equal(hasApiPermission(inventoryReader, decisionRules), false);
  assert.equal(hasApiPermission(inventoryManager, decisionRules), true);
});

test('conferencing permission is independently required and is not granted by default roles', () => {
  const featurePermission = permissions.find(([slug]) => slug === 'access_internal_conferencing');
  assert.deepEqual(featurePermission?.slice(1, 4), [
    'read', 'Internal Video & Audio Conferencing', false
  ]);
  for (const rolePermissionSlugs of Object.values(rolePermissions)) {
    assert.equal(rolePermissionSlugs.includes('access_internal_conferencing'), false);
  }

  const request = (grantedPermissions) => ({
    method: 'GET',
    path: '/meetings/42',
    user: { permissions: grantedPermissions }
  });
  const meetingPermission = { action: 'read', subject: 'Meeting', ownUserOnly: false };
  const conferencingPermission = {
    action: 'read', subject: 'Internal Video & Audio Conferencing', ownUserOnly: false
  };
  const errors = [];
  enforceApiPermission(request([meetingPermission]), {}, (error) => errors.push(error));
  assert.equal(errors.at(-1)?.status, 403);

  enforceApiPermission(request([conferencingPermission]), {}, (error) => errors.push(error));
  assert.equal(errors.at(-1)?.status, 403, 'the existing Meeting permission remains required');

  const authorized = request([meetingPermission, conferencingPermission]);
  let continued = false;
  enforceApiPermission(authorized, {}, (error) => {
    assert.equal(error, undefined);
    continued = true;
  });
  assert.equal(continued, true);
  assert.equal(authorized.permissionAuthorized, true);
});

test('live conferencing permission resolves role and direct grants from the database', async () => {
  for (const granted of [false, true]) {
    const database = {
      execute: async (query, parameters) => {
        assert.match(query, /FROM user_permissions/);
        assert.match(query, /FROM role_permissions/);
        assert.deepEqual(parameters, [
          'access_internal_conferencing', 'Internal Video & Audio Conferencing',
          18, 18, 18, 18
        ]);
        return [granted ? [{ 1: 1 }] : []];
      }
    };
    assert.equal(await hasInternalConferencingPermission(database, 18), granted);
  }
});

test('user-management APIs require an all-scope Manage Users grant', () => {
  const permissions = [
    permissionsForApiRequest('GET', '/admin/users'),
    permissionsForApiRequest('GET', '/admin/departments'),
    permissionsForApiRequest('PUT', '/admin/rbac/users/42/roles'),
    permissionsForApiRequest('GET', '/admin/rbac/users/permissions')
  ];
  const manageUsers = [{ action: 'manage', subject: 'Users', ownUserOnly: false }];

  for (const requirements of permissions) {
    assert.equal(hasApiPermission(manageUsers, requirements), true);
    assert.equal(hasApiPermission([
      { action: 'manage', subject: 'Users', ownUserOnly: true }
    ], requirements), false);
    assert.equal(hasApiPermission([
      { action: 'read', subject: 'Users', ownUserOnly: false }
    ], requirements), false);
  }
});

test('Payment approval permission opens only the Finance review workflow', () => {
  const approval = [{ action: 'approve', subject: 'Payment', ownUserOnly: false }];
  const financeQueueRules = permissionsForApiRequest('GET', '/payments/finance/requests');
  const financeDetailRules = permissionsForApiRequest('GET', '/payments/finance/requests/14');
  const decisionRules = permissionsForApiRequest('POST', '/payments/finance/requests/14/decision');
  const forwardRules = permissionsForApiRequest('POST', '/payments/finance/requests/14/forward');
  const pettyCashRules = permissionsForApiRequest('GET', '/payments/petty-cash/instructions');

  assert.equal(hasApiPermission(approval, financeQueueRules), true);
  assert.equal(hasApiPermission(approval, financeDetailRules), true);
  assert.equal(hasApiPermission(approval, decisionRules), true);
  assert.equal(hasApiPermission(approval, forwardRules), true);
  assert.equal(hasApiPermission(approval, pettyCashRules), false);
});

test('Finance payment-document reads are permission-gated', () => {
  const packageListRules = permissionsForApiRequest('GET', '/goods-receipts/finance-packages');
  const packageRules = permissionsForApiRequest('GET', '/goods-receipts/finance-package/42');
  const documentRules = permissionsForApiRequest('GET', '/goods-receipts/finance-package/42/uploaded/7');
  const uploadRules = permissionsForApiRequest('POST', '/goods-receipts/finance-package/42/documents');
  const financePermissions = [{ action: 'read', subject: 'Payment', ownUserOnly: false }];
  const procurementPermissions = [{ action: 'manage', subject: 'GoodsReceipt', ownUserOnly: false }];

  assert.equal(hasApiPermission(financePermissions, packageListRules), true);
  assert.equal(hasApiPermission(financePermissions, packageRules), true);
  assert.equal(hasApiPermission(financePermissions, documentRules), true);
  assert.equal(hasApiPermission(financePermissions, uploadRules), false);
  assert.equal(hasApiPermission(procurementPermissions, packageListRules), false);
});

test('Supervisor requisition API grants support the merged Requester workflow', () => {
  const createRules = permissionsForApiRequest('POST', '/portal/requester/requisitions');
  const readRules = permissionsForApiRequest('GET', '/portal/requester/requisitions/42');
  const supervisorPermissionSlugs = rolePermissions.supervisor;

  assert.ok(supervisorPermissionSlugs.includes('create_requisitions'));
  assert.equal(hasApiPermission([
    { action: 'create', subject: 'Requisition', ownUserOnly: true }
  ], createRules), true);
  assert.equal(hasApiPermission([
    { action: 'read', subject: 'Requisition', ownUserOnly: true }
  ], readRules), true);
});

test('notification self-service is scoped to the authenticated user', () => {
  const readRules = permissionsForApiRequest('GET', '/notifications');
  const moduleReadRules = permissionsForApiRequest('PATCH', '/notifications/read-module');
  const createRules = permissionsForApiRequest('POST', '/notifications');
  assert.equal(readRules[0].action, 'read');
  assert.equal(readRules[0].scope, 'own');
  assert.equal(moduleReadRules[0].action, 'read');
  assert.equal(moduleReadRules[0].scope, 'own');
  assert.equal(createRules[0].action, 'create');
  assert.equal(createRules[0].scope, 'own');
  assert.ok(rolePermissions.supervisor.includes('read_notifications'));
  assert.ok(rolePermissions.supervisor.includes('create_notifications'));
  assert.ok(rolePermissions.auditor.includes('read_notifications'));
  assert.equal(hasApiPermission([
    { action: 'read', subject: 'Notification', ownUserOnly: true }
  ], readRules), true);
  assert.equal(hasApiPermission([
    { action: 'read', subject: 'Notification', ownUserOnly: true }
  ], moduleReadRules), true);
  assert.equal(hasApiPermission([
    { action: 'create', subject: 'Notification', ownUserOnly: true }
  ], createRules), true);
});

test('supervisors can clear notification counts for Stock Overview', () => {
  const apiSource = readFileSync(new URL('../src/routes/api.js', import.meta.url), 'utf8');
  const supervisorPages = apiSource.split("if (role === 'supervisor') {")[1]?.split('\n  }')[0] || '';
  assert.ok(supervisorPages.includes('SIDEBAR_PAGES.stockOverview'));
  assert.ok(apiSource.includes("n.link LIKE '#/supervisor/Stock%20Overview%'"));
});

test('Auditor role grants read-only access to the audit log endpoint', () => {
  const auditLogRules = permissionsForApiRequest('GET', '/auditor/audit-logs');
  const supplierRules = permissionsForApiRequest('GET', '/suppliers');
  assert.ok(rolePermissions.auditor.includes('read_audit_logs'));
  assert.equal(auditLogRules[0].action, 'read');
  assert.equal(auditLogRules[0].subject, 'AuditLog');
  assert.equal(hasApiPermission([
    { action: 'read', subject: 'AuditLog', ownUserOnly: false }
  ], auditLogRules), true);
  assert.equal(hasApiPermission([
    { action: 'manage', subject: 'Supplier', ownUserOnly: false }
  ], supplierRules), true);
});

test('loadAuthorization separates per-role grants from administrator-added permissions', async () => {
  const rows = [
    { role: 'storekeeper', actionSlug: 'read_inventory', action: 'read', subject: 'Inventory', ownUserOnly: 0 },
    { role: 'storekeeper', actionSlug: 'manage_purchase_orders', action: 'manage', subject: 'PurchaseOrder', ownUserOnly: 0 }
  ];
  const database = {
    execute: async (query) => query.includes('FROM user_permissions') ? [[]] : [rows]
  };
  const authorization = await loadAuthorization(database, 12);
  const bySlug = Object.fromEntries(authorization.permissions.map((item) => [item.actionSlug, item]));

  assert.equal(bySlug.read_inventory.addedByAdmin, false);
  assert.equal(bySlug.manage_purchase_orders.addedByAdmin, true);
  assert.deepEqual(authorization.rolePermissions.storekeeper.map((item) => item.actionSlug).sort(), [
    'manage_purchase_orders', 'read_inventory'
  ]);
  assert.equal(hasApiPermission(authorization.permissions.filter((item) => item.addedByAdmin),
    permissionsForApiRequest('GET', '/purchase-orders')), true);
});

test('permission seeds include the supervisor goods receipt review grant', () => {
  const seededSlugs = new Set(permissions.map(([slug]) => slug));
  assert.equal(seededSlugs.has('review_goods_receipts'), true);
  assert.ok(rolePermissions.supervisor.includes('review_goods_receipts'));
  const rules = permissionsForApiRequest('GET', '/portal/supervisor/goods-receipts');
  assert.equal(hasApiPermission([{
    action: 'review', subject: 'GoodsReceipt', ownUserOnly: false
  }], rules), true);
});
