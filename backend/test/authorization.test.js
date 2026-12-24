import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { abilityForPermissions, hasPermission, loadAuthorization } from '../src/lib/authorization.js';
import { hasApiPermission, permissionsForApiRequest } from '../src/lib/route-permissions.js';
import { rolePermissions } from '../src/seeds/role_permissions.js';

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
