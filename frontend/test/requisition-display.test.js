import { test } from 'node:test';
import assert from 'node:assert/strict';
import { requisitionDisplayReference } from '../src/utils/requisitionDisplay.js';

test('requisition display reference uses HHR, department name, month, year and sequence', () => {
  assert.equal(requisitionDisplayReference({
    department: 'Finance',
    submittedAt: '2026-01-15T23:30:00Z',
    departmentSequence: 7
  }), 'HHR/Finance/01/26/0007');
});

test('requisition display reference normalises department names with spaces', () => {
  assert.equal(requisitionDisplayReference({
    department: 'Social Welfare',
    submittedAt: '2026-01-15T23:30:00Z',
    departmentSequence: 4
  }), 'HHR/Social-Welfare/01/26/0004');
});

test('requisition display reference prefers the reference supplied by the API', () => {
  assert.equal(requisitionDisplayReference({
    displayReference: 'HHR/Finance/11/26/0003',
    submittedAt: '2026-01-15T23:30:00Z',
    departmentSequence: 7
  }), 'HHR/Finance/11/26/0003');
});

test('requisition display reference accepts API aliases and display metadata', () => {
  assert.equal(requisitionDisplayReference({
    requisitionDisplayReference: 'HHR/Finance/01/26/0007',
    displaySubmittedAt: '2026-01-15T23:30:00Z',
    displayDepartment: 'Finance',
    displayDepartmentSequence: 7
  }), 'HHR/Finance/01/26/0007');
  assert.equal(requisitionDisplayReference({
    displaySubmittedAt: '2026-01-15T23:30:00Z',
    displayDepartment: 'Finance',
    displayDepartmentSequence: 7
  }), 'HHR/Finance/01/26/0007');
});

test('requisition display reference falls back safely for drafts', () => {
  assert.equal(requisitionDisplayReference({
    department: 'Procurement',
    createdAt: '2026-11-28 10:05:00'
  }), 'HHR/Procurement/11/26/0001');
  assert.equal(requisitionDisplayReference({}), 'HHR/—/—/—/0001');
});
