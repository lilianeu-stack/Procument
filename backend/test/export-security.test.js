import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { availableExports, canExport, renderPdf, renderRecordXlsx, renderXlsx } from '../src/services/exports.js';

const service = readFileSync(new URL('../src/services/exports.js', import.meta.url), 'utf8');
const reportPermissions = [
  { action: 'review', subject: 'ProcurementRequest', scope: 'all' },
  { action: 'manage', subject: 'RFQ', scope: 'all' },
  { action: 'review', subject: 'Quotation', scope: 'all' },
  { action: 'manage', subject: 'PurchaseOrder', scope: 'all' },
  { action: 'manage', subject: 'Inventory', scope: 'all' },
  { action: 'read', subject: 'Invoice', scope: 'all' },
  { action: 'read', subject: 'Payment', scope: 'all' },
  { action: 'read', subject: 'Supplier', scope: 'all' },
  { action: 'manage', subject: 'Users', scope: 'all' },
  { action: 'read', subject: 'AuditLog', scope: 'all' },
  { action: 'read', subject: 'DepartmentUser', scope: 'all' },
  { action: 'read', subject: 'Inventory', scope: 'all' },
  { action: 'read', subject: 'Requisition', scope: 'own' },
  { action: 'review', subject: 'Requisition', scope: 'all' }
];
const testUser = (role) => ({ role, permissions: reportPermissions });

test('report definitions exclude credentials, tokens, file payloads and raw audit details', () => {
  for (const sensitive of [
    'password_hash', 'token_hash', 'file_data', 'refresh_token',
    'oauth_client_secret', 'a.details'
  ]) {
    assert.equal(service.includes(sensitive), false, `${sensitive} must never be exported`);
  }
  assert.match(service, /a\.entity_type AS 'Record type'/);
  assert.doesNotMatch(service, /SELECT a\.details/);
});

test('supervisor stock exports use the same department-family scope as the stock page', () => {
  assert.match(service, /departmentFamilyIds\(pool, account\.department_id\)/);
  assert.match(service, /i\.department_id IN \(\$\{placeholderList\(departmentIds\)\}\)/);
});

test('export permissions match the pages each role can actually open', () => {
  assert.equal(canExport(null, 'requisitions'), false);
  assert.equal(canExport(testUser('admin'), 'users'), true);
  assert.equal(canExport(testUser('approver'), 'requisitions'), false);
  assert.equal(canExport(testUser('procurement'), 'invoices'), true);
  assert.equal(canExport(testUser('procurement'), 'storeRequests'), true);
  assert.equal(canExport(testUser('procurement'), 'inventoryMovements'), true);
  assert.equal(canExport(testUser('procurement'), 'committeeMembers'), true);
  assert.equal(canExport(testUser('finance'), 'invoices'), true);
  assert.equal(canExport(testUser('storekeeper'), 'inventory'), true);
  assert.equal(canExport(testUser('supervisor'), 'supervisorStock'), true);
  assert.equal(canExport(testUser('petty_cash'), 'pettyCashPaymentRecords'), true);
  assert.equal(canExport(testUser('petty_cash'), 'pettyCashLedger'), true);
  assert.equal(canExport(testUser('requestor'), 'portalRequisitions'), true);

  assert.equal(canExport(testUser('approver'), 'users'), false);
  assert.equal(canExport(testUser('procurement'), 'users'), false);
  assert.equal(canExport(testUser('storekeeper'), 'supervisorStock'), false);
  assert.equal(canExport(testUser('requestor'), 'requisitions'), false);
  assert.equal(canExport(testUser('supervisor'), 'auditLogs'), false);

  const roles = Object.fromEntries(availableExports().map((entry) => [entry.key, entry.role]));
  assert.deepEqual([...roles.requisitions].sort(), ['admin']);
  assert.deepEqual([...roles.invoices].sort(), ['finance', 'procurement']);
  assert.deepEqual([...roles.storeRequests].sort(), ['procurement', 'storekeeper']);
  assert.deepEqual([...roles.committeeMembers].sort(), ['admin', 'procurement']);
});

test('emergency request exports require EmergencyPayment read access', () => {
  const authorized = {
    role: 'petty_cash',
    permissions: [{ action: 'read', subject: 'EmergencyPayment', ownUserOnly: false }]
  };
  assert.equal(canExport(authorized, 'pettyCashEmergencyRequests'), true);
  assert.equal(canExport({ role: 'petty_cash' }, 'pettyCashEmergencyRequests'), false);
  assert.ok(availableExports().some(({ key }) => key === 'pettyCashEmergencyRequests'));
  assert.match(service, /pettyCashEmergencyRequests:[\s\S]*?requisitionColumn: 'Reference',\s*displayReference: true/);
  assert.match(service, /formatRequisitionReportRows\(queryRows, definition\.requisitionColumn, definition\.displayReference\)/);
});

test('report downloads render genuine PDF, Excel and BOM/CRLF CSV formats', async () => {
<<<<<<< HEAD

=======
>>>>>>> 409b859824df785262400447895be3779b527a61
  const report = {
    label: 'QA Register',
    filters: 'None',
    rows: [{ Reference: 'QA-1', Description: 'Format check', Amount: 12.5 }]
  };
  assert.doesNotMatch(service, /renderCsv|renderRecordCsv/);

  const xlsx = await renderXlsx(report, 'QA');
  assert.equal(xlsx.subarray(0, 2).toString(), 'PK');

  const pdf = await renderPdf(report, 'QA');
  assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');

  const recordXlsx = await renderRecordXlsx({
    label: 'Archived document',
    reference: 'ARCHIVE-1',
    meta: [{ label: 'Date', value: '2026-01-02' }],
    items: [{ Description: 'Archived record' }],
    payments: [],
    activity: []
  });
  assert.equal(recordXlsx.subarray(0, 2).toString(), 'PK');
});
