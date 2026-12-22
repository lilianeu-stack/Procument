import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  requisitionDisplayReference, supplierRequisitionDisplayReference
} from '../src/utils/requisition-display.js';

test('backend display reference uses HHR, department name, month, year and sequence', () => {
  assert.equal(requisitionDisplayReference({
    submittedAt: '2026-11-28T12:05:00Z',
    department: 'Finance',
    departmentSequence: 3,
    reference: 'PR-2026-097524'
  }), 'HHR/Finance/11/26/0003');
});

test('backend display reference normalises department names with spaces', () => {
  assert.equal(requisitionDisplayReference({
    submittedAt: '2026-11-28T12:05:00Z',
    displayDepartment: 'Social Welfare',
    departmentSequence: 2
  }), 'HHR/Social-Welfare/11/26/0002');
});

test('backend requisition display reference prefers an API-supplied value', () => {
  assert.equal(requisitionDisplayReference({
    displayReference: 'HHR/Finance/11/26/0003',
    submittedAt: '2026-11-28T21:05:00Z'
  }), 'HHR/Finance/11/26/0003');
});

test('backend requisition display reference accepts the common API alias', () => {
  assert.equal(requisitionDisplayReference({
    requisitionDisplayReference: 'HHR/Finance/11/26/0003',
    reference: 'PR-2026-097524'
  }), 'HHR/Finance/11/26/0003');
});

test('supplier display reference keeps the request identity but omits the department', () => {
  assert.equal(supplierRequisitionDisplayReference({
    submittedAt: '2026-11-28T12:05:00Z',
    department: 'Finance',
    departmentSequence: 3
  }), 'HHR/11/26/0003');
  assert.equal(supplierRequisitionDisplayReference({
    displayReference: 'HHR/Social-Welfare/11/26/0002'
  }), 'HHR/11/26/0002');

  const supplierRoute = readFileSync(new URL('../src/routes/supplier.js', import.meta.url), 'utf8');
  const pricingRoute = readFileSync(new URL('../src/routes/purchase-order-pricing.js', import.meta.url), 'utf8');
  assert.match(supplierRoute, /supplierDisplayReference: supplierRequisitionDisplayReference\(rfq\)/);
  assert.match(pricingRoute, /requisitionDisplayReference: supplierRequisitionDisplayReference\(row\)/);
});
