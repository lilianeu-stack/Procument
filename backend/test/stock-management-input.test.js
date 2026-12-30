import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseSubStockInput, parseSubStockStockInInput, parseSubStockStockOutInput
} from '../src/services/stock-management-input.js';

const validInput = {
  name: 'Accounts stock',
  code: 'ACC-01',
  departmentId: 3,
  subDepartmentId: 8,
  description: 'Office supplies',
  status: 'Active',
  supervisorId: null,
  stockKeeperId: null
};

test('Sub-Stock validation requires the selected department and an existing Sub-Department ID', () => {
  const valid = parseSubStockInput(validInput);
  assert.equal(valid.error, undefined);
  assert.equal(valid.input.departmentId, 3);
  assert.equal(valid.input.subDepartmentId, 8);

  assert.match(parseSubStockInput({ ...validInput, departmentId: '' }).error, /Parent Department/);
  assert.match(parseSubStockInput({ ...validInput, subDepartmentId: '' }).error, /Sub-Department/);
  assert.match(parseSubStockInput({ ...validInput, status: '' }).error, /Active or Inactive/);
});

test('Sub-Stock updates inherit omitted fields but reject malformed or duplicate-ready codes', () => {
  const updated = parseSubStockInput(
    { name: 'Accounts main stock' },
    { ...validInput, departmentId: '3', subDepartmentId: '8' }
  );
  assert.equal(updated.error, undefined);
  assert.equal(updated.input.departmentId, 3);
  assert.equal(updated.input.subDepartmentId, 8);
  assert.equal(updated.input.code, 'ACC-01');

  assert.match(parseSubStockInput({ ...validInput, code: 'bad code' }).error, /unique Sub-Stock code/);
});

test('Sub-Stock Stock In requires an assigned item, source, valid date, quantity, and idempotency key', () => {
  const valid = parseSubStockStockInInput({
    itemId: 12, quantity: 3, source: 'Supplier', date: '2026-12-29', idempotencyKey: 'transaction-key-123'
  });
  assert.equal(valid.error, undefined);
  assert.equal(valid.input.itemId, 12);
  assert.equal(valid.input.quantity, 3);

  assert.match(parseSubStockStockInInput({
    itemId: 12, quantity: 0, source: '', date: 'not-a-date', idempotencyKey: 'short'
  }).error, /Stock-in date/);
  assert.match(parseSubStockStockInInput({
    itemId: 12, quantity: 1.5, source: 'Supplier', date: '2026-12-29', idempotencyKey: 'transaction-key-123'
  }).error, /positive quantity/);
});

test('Sub-Stock Stock Out requires an accepted request item, recipient, date, and positive quantity', () => {
  const valid = parseSubStockStockOutInput({
    itemId: 12, requestItemId: 44, quantity: 2, receivedBy: 'Requester',
    date: '2026-12-29', idempotencyKey: 'transaction-key-456'
  });
  assert.equal(valid.error, undefined);
  assert.equal(valid.input.requestItemId, 44);

  assert.match(parseSubStockStockOutInput({
    itemId: 12, requestItemId: 44, quantity: 2, receivedBy: '',
    date: '2026-12-29', idempotencyKey: 'transaction-key-456'
  }).error, /recipient/);
  assert.match(parseSubStockStockOutInput({
    itemId: 12, requestItemId: 44, quantity: 2, receivedBy: 'Requester',
    date: '', idempotencyKey: 'transaction-key-456'
  }).error, /Stock-out date/);
});
