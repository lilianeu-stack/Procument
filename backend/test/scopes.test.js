import { test } from 'node:test';
import assert from 'node:assert/strict';
import { purchaseOrderScope, requisitionScope, storeRequestScope } from '../src/lib/scopes.js';
import { eligibleStockkeepers } from '../src/services/stockkeeper-scope.js';

test('requisitions are scoped to requesters, supervisors, or procurement administrators', () => {
  assert.deepEqual(requisitionScope({ id: 7, role: 'requestor' }), {
    clause: 'r.requester_id = ?',
    params: [7]
  });
  assert.deepEqual(requisitionScope({ id: 4, role: 'supervisor', departmentId: 3 }), {
    clause: 'r.department_id = ?',
    params: [3]
  });
  assert.deepEqual(requisitionScope({ id: 4, role: 'supervisor' }), {
    clause: '1 = 0',
    params: []
  });
  assert.equal(requisitionScope({ role: 'procurement_admin' }).clause, '1 = 1');
  assert.equal(requisitionScope({ role: 'finance' }).clause, '1 = 0');
});

test('store requests are scoped to request owners and supervisor departments', () => {
  assert.deepEqual(storeRequestScope({ id: 9, role: 'requestor' }), {
    clause: 'sr.requester_id = ?',
    params: [9]
  });
  assert.deepEqual(storeRequestScope({ id: 4, role: 'supervisor', departmentId: 8 }), {
    clause: 'sr.department_id = ?',
    params: [8]
  });
  assert.equal(storeRequestScope({ role: 'storekeeper' }).clause, '1 = 1');
});

test('purchase order visibility is limited to business roles and supervisor departments', () => {
  assert.equal(purchaseOrderScope({ role: 'procurement_admin' }).clause, '1 = 1');
  assert.equal(purchaseOrderScope({ role: 'requestor' }).clause, '1 = 0');
  const supervisorScope = purchaseOrderScope({ role: 'supervisor', departmentId: 5 });
  assert.match(supervisorScope.clause, /r\.department_id = \?/);
  assert.deepEqual(supervisorScope.params, [5]);
});

test('eligible Stock Keepers prefer the request department and use central Stores only as fallback', async () => {
  const calls = [];
  const connection = {
    async execute(query) {
      calls.push(query);
      if (query.includes('SELECT parent_id AS parentId')) return [[{ parentId: null }]];
      if (query.includes('FROM users u LEFT JOIN departments d')) {
        return [[{ id: 8, name: 'Local Keeper', departmentId: 20, parentId: null }]];
      }
      if (query.includes('JOIN departments stores')) {
        return [[{ id: 9, name: 'Central Keeper', departmentId: 3, parentId: null }]];
      }
      throw new Error(`Unexpected query: ${query}`);
    }
  };

  const fallback = await eligibleStockkeepers(connection, 11);
  assert.deepEqual(fallback.map((user) => user.id), [9]);
  assert.equal(calls.some((query) => query.includes('JOIN departments stores')), true);

  connection.execute = async (query) => {
    if (query.includes('SELECT parent_id AS parentId')) return [[{ parentId: null }]];
    if (query.includes('FROM users u LEFT JOIN departments d')) {
      return [[{ id: 10, name: 'Local Keeper', departmentId: 11, parentId: null }]];
    }
    if (query.includes('JOIN departments stores')) throw new Error('Central Stores must not be used when local staff exist.');
    throw new Error(`Unexpected query: ${query}`);
  };
  const local = await eligibleStockkeepers(connection, 11);
  assert.deepEqual(local.map((user) => user.id), [10]);

  connection.execute = async (query) => {
    if (query.includes('SELECT parent_id AS parentId')) return [[{ parentId: null }]];
    if (query.includes('FROM users u LEFT JOIN departments d')) return [[]];
    if (query.includes('JOIN departments stores')) return [[]];
    throw new Error(`Unexpected query: ${query}`);
  };
  assert.deepEqual(await eligibleStockkeepers(connection, 11), []);
});
