import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (relative) => readFileSync(new URL(relative, import.meta.url), 'utf8');
const workspace = read('../src/components/portals/PaymentWorkspace.jsx');
const exportsService = read('../../backend/src/services/exports.js');

test('Petty Cash payment records can be downloaded as PDF or Excel', () => {
  assert.ok(workspace.includes("import DownloadButton from '../ui/DownloadButton.jsx';"));
  assert.ok(workspace.includes('<DownloadButton type="pettyCashInstruction" id={detail.id} format="pdf" label="Download PDF" />'));
  assert.ok(workspace.includes('<DownloadButton type="pettyCashInstruction" id={detail.id} format="xlsx" label="Download Excel" />'));
});

test('the Petty Cash export shows the item details and when the payment was confirmed', () => {
  const reportDefinition = exportsService.slice(
    exportsService.indexOf('  pettyCashPayments: {'),
    exportsService.indexOf('  invoices: {')
  );
  const definition = exportsService.slice(
    exportsService.indexOf('  pettyCashInstruction: {'),
    exportsService.indexOf('  storeRequest: {')
  );
  assert.ok(definition.includes("roles: ['admin', 'finance', 'petty_cash']"));
  assert.ok(definition.includes('${REQUISITION_DISPLAY_SQL}'));
  assert.ok(definition.includes('FROM requisition_items ri'));
  assert.ok(definition.includes('AS confirmedAt'));
  assert.ok(definition.includes('paymentsSql:'));
  assert.ok(definition.includes("COALESCE(p.momo_identification_type, '') AS 'MoMo identification type'"));
  assert.ok(definition.includes("COALESCE(p.momo_identification_value, '') AS 'MoMo identification value'"));
  assert.ok(!definition.includes('activitySql'));
  assert.ok(reportDefinition.includes("AS 'Payment details'"));
  assert.ok(reportDefinition.includes('p.momo_identification_type'));
  assert.ok(reportDefinition.includes('p.momo_identification_value'));
  assert.ok(exportsService.includes("table('Payments', record.payments)"));
  assert.ok(exportsService.includes("addSheet('Payments', record.payments)"));
  assert.ok(exportsService.includes('confirmedAt: localDateTime(row.confirmedAt)'));
  assert.ok(exportsService.includes("confirmedAt: 'Payment confirmed on'"));
  assert.ok(exportsService.includes("Number(row.assignedToId) !== Number(user.id)"));
});
