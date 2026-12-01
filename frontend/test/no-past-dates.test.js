import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (relative) => readFileSync(new URL(relative, import.meta.url), 'utf8');
const requestForm = read('../src/components/portals/CreatePurchaseRequest.jsx');
const orders = read('../src/pages/PurchaseOrdersPage.jsx');
const grn = read('../src/components/ui/SupplierGRNForm.jsx');
const binCards = read('../src/components/portals/StockKeeperBinCards.jsx');
const supplierModal = read('../src/components/portals/SupplierSelectionModal.jsx');
const dateRange = read('../src/components/ui/DateRangeFilter.jsx');

test('Requested date disables past dates in the picker and rejects past values', () => {
  assert.match(requestForm, /type="date" min=\{today\}/);
  assert.match(requestForm, /form\.requiredBy < today/);
  assert.match(requestForm, /Requested date cannot be in the past/);
});

test('both purchase order delivery date pickers disable past dates', () => {
  assert.equal((orders.match(/min=\{TODAY\}/g) || []).length, 2);
  assert.match(orders, /The delivery date cannot be in the past/);
});

test('GRN and stock transaction date pickers disable past dates', () => {
  assert.match(grn, /type="date" min=\{TODAY\}/);
  assert.match(grn, /The GRN date cannot be in the past/);
  assert.match(binCards, /type="date" min=\{TODAY\}/);
  assert.match(binCards, /The transaction date cannot be in the past/);
});

test('entry date defaults use the configured local business date', () => {
  for (const source of [requestForm, orders, grn, binCards, supplierModal]) {
    assert.match(source, /toDateInputValue/);
  }
  assert.doesNotMatch(supplierModal, /new Date\(\)\.toISOString\(\)\.slice\(0, 10\)/);
});

test('report date filters still allow past dates', () => {
  assert.match(dateRange, /min=\{min\}/);
  assert.doesNotMatch(dateRange, /const TODAY = toDateInputValue\(\)/);
});
