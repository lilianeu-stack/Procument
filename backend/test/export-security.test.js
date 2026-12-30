import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ExcelJS from 'exceljs';
import {
  availableExports, canExport, renderPdf, renderRecordPdf, renderRecordXlsx, renderXlsx
} from '../src/services/exports.js';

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
const pdfText = (pdf) => [...pdf.toString('latin1').matchAll(/<([0-9a-f]{2,})>/gi)]
  .map((match) => Buffer.from(match[1], 'hex').toString('latin1'))
  .join('');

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

test('supervisor stock exports use the same Sub-Stock scope as the stock page', () => {
  const stockScope = service.slice(
    service.indexOf("if (definition.scope === 'supervisor-stock')"),
    service.indexOf("if (!assignedRoles(user).has('supervisor'))")
  );
  assert.match(stockScope, /loadSupervisorSubStockIds\(\s*pool,\s*user\.id/);
  assert.match(stockScope, /AND i\.sub_stock_id IN \(\$\{placeholderList\(subStockIds\)\}\)/);
  assert.doesNotMatch(stockScope, /i\.department_id IS NULL/);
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
  assert.equal(canExport(testUser('storekeeper'), 'stockkeeperCurrentBalance'), true);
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

test('RFQ record exports include invitation items and supplier itemized prices', async () => {
  const quotedItem = {
    quotationId: 7, Supplier: 'Example Supplier', Item: 'Laptop',
    Description: 'Business laptop', Quantity: 2, Unit: 'each',
    'Unit price': 500, 'Line total': 1000, Comment: 'Warranty included'
  };
  const record = {
    type: 'rfq',
    label: 'Request for Quotation',
    reference: 'RFQ-TEST-1',
    displayReference: 'RFQ-TEST-1',
    row: { status: 'Sent', invitationMessage: 'Please quote all requested items.' },
    meta: [
      { label: 'Reference', value: 'RFQ-TEST-1' },
      { label: 'Title', value: 'Computer equipment' },
      { label: 'Invitation message', value: 'Please quote all requested items.' }
    ],
    items: [{ Item: 'Laptop', Description: 'Business laptop', Quantity: 2, Unit: 'each' }],
    quotations: [{
      quotationId: 7, Supplier: 'Example Supplier', Contact: 'Alex Example',
      Email: 'supplier@example.test', Phone: '123456789', Company: 'Example Ltd',
      Amount: 1000, 'Delivery days': 5, 'Delivery date': '2026-04-20',
      'Quality score': 4, 'Rating score': 5, Notes: 'Includes warranty',
      Submitted: '2026-04-01 10:00:00', Status: 'Submitted', items: [quotedItem]
    }],
    quotationItems: [quotedItem],
    payments: [],
    activity: []
  };

  const pdf = await renderRecordPdf(record);
  assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');
  const pdfText = [...pdf.toString('latin1').matchAll(/<([0-9a-f]{2,})>/gi)]
    .map((match) => Buffer.from(match[1], 'hex').toString('latin1'))
    .join('');
  for (const text of [
    'REQUEST FOR QUOTATION', 'INVITATION SENT TO SUPPLIERS',
    'ITEMS INCLUDED IN THE INVITATION', 'SUPPLIER QUOTATION: Example Supplier',
    'QUOTED ITEMS AND PRICES', 'Laptop', 'Warranty included'
  ]) {
    assert.ok(pdfText.includes(text), `RFQ PDF should include ${text}`);
  }

  const xlsx = await renderRecordXlsx(record);
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(xlsx);
  assert.deepEqual(workbook.worksheets.map((sheet) => sheet.name), [
    'Summary', 'Items', 'Supplier responses', 'Quoted item prices'
  ]);
  assert.equal(workbook.getWorksheet('Quoted item prices').getCell('C2').value, 'Laptop');
});

test('RFQ quotation PDFs display the supplier quote and every itemized price', async () => {
  const record = {
    type: 'rfqQuotation',
    label: 'RFQ Quotation',
    reference: 'Acme Office Supplies · RFQ-2026-041',
    displayReference: 'Acme Office Supplies · RFQ-2026-041',
    row: {
      status: 'Submitted', submittedAt: '2026-12-22 10:30:00',
      supplier: 'Acme Office Supplies', supplierContact: 'Jordan Example',
      supplierEmail: 'sales@example.test', supplierPhone: '+250 700 000 111',
      company: 'Acme Ltd', rfq: 'RFQ-2026-041', rfqStatus: 'Evaluating',
      requisition: 'HHR/ICT/12/26/0001', title: 'Office IT Equipment',
      department: 'Information Technology', dueDate: '2026-12-29',
      amount: 1750000, deliveryDays: 5, deliveryDate: '2026-12-27',
      validityDays: 30, qualityScore: 4, ratingScore: 5,
      invitationMessage: 'Dear supplier, please submit your best price for the requested items. Include current product specifications, availability, warranties, delivery timelines, and any applicable taxes. Please ensure that your quotation remains valid for 30 days and reaches Procurement before the response deadline. Thank you for your cooperation.',
      instructions: 'Quote all requested items.',
      terms: 'Prices must remain valid for 30 days.',
      notes: 'Prices include delivery and warranty.'
    },
    meta: [],
    items: [
      {
        Item: 'Business laptop', Description: '14-inch business laptop, 16 GB RAM, 512 GB SSD',
        Quantity: 2, Unit: 'each', 'Unit price': 850000, 'Line total': 1700000,
        Comment: 'Includes 2-year warranty'
      },
      {
        Item: 'Wireless mouse', Description: 'USB wireless optical mouse',
        Quantity: 2, Unit: 'each', 'Unit price': 25000, 'Line total': 50000,
        Comment: 'Included with delivery'
      }
    ],
    payments: [],
    activity: []
  };
  const pdf = await renderRecordPdf(record);
  const pdfText = [...pdf.toString('latin1').matchAll(/<([0-9a-f]{2,})>/gi)]
    .map((match) => Buffer.from(match[1], 'hex').toString('latin1'))
    .join('');
  assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');
  for (const text of [
    'RFQ QUOTATION', 'Acme Office Supplies', 'RFQ-2026-041',
    'ITEMIZED PRICES', 'Business laptop', '850,000.00',
    '1,700,000.00', 'Wireless mouse', '25,000.00', '50,000.00',
    'Page 1 of 1', 'Prices include delivery and warranty.'
  ]) {
    assert.ok(pdfText.includes(text), `RFQ quotation PDF should include ${text}`);
  }
  for (const text of ['Quality score', 'Rating score', 'Quoted item details',
    '14-inch business laptop', 'Includes 2-year warranty']) {
    assert.equal(pdfText.includes(text), false, `RFQ quotation PDF must omit ${text}`);
  }
});

test('purchase order PDFs use the official supplier form and only show the relevant signature', async () => {
  const recordFor = (status) => ({
    type: 'purchaseOrder',
    label: 'Purchase Order',
    reference: 'PO-TEST-1',
    row: {
      status,
      createdAt: '2026-12-20',
      approvedAt: status === 'Approved' ? '2026-12-24' : null,
      supplier: 'Example Supplier',
      supplierContact: 'Jordan Example · +250700000000',
      supplierAddress: 'Kigali, Rwanda',
      type: 'Standard',
      deliveryDate: '2026-12-31',
      subtotal: 1000,
      total: 1000,
      preparedBy: 'Procurement',
      preparedSignature: 'invalid-test-signature',
      approvedBy: 'Approver',
      approvedSignature: status === 'Approved' ? 'invalid-test-signature' : null
    },
    meta: [{ label: 'Reference', value: 'PO-TEST-1' }],
    items: [{
      Item: 'Desk lamp', Description: 'LED desk lamp',
      Quantity: 2, Unit: 'each', 'Line total': 1000
    }],
    activity: [{ Action: 'created', Actor: 'Procurement' }]
  });

  const approvedPdf = await renderRecordPdf(recordFor('Approved'));
  const approvedText = pdfText(approvedPdf);
  assert.ok(approvedText.includes('PURCHASE ORDER'));
  assert.ok(approvedText.includes('Gentlemen:'));
  assert.ok(approvedText.includes('Desk lamp'));
  assert.ok(approvedText.includes('Approved By:'));
  assert.equal(approvedText.includes('Prepared By:'), false);
  assert.equal(approvedText.includes('Activity and approval history'), false);

  const pendingPdf = await renderRecordPdf(recordFor('Pending approval'));
  const pendingText = pdfText(pendingPdf);
  assert.ok(pendingText.includes('Prepared By:'));
  assert.equal(pendingText.includes('Approved By:'), false);
});
