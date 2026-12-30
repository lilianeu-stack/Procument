import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadSupervisorSubStockIds } from '../src/services/sub-stock-scope.js';
import { loadStockkeeperSubStockIds } from '../src/services/stockkeeper-scope.js';

test('Supervisor and Reviewer stock scope is resolved only from their department assignments', async () => {
  const calls = [];
  const connection = {
    execute: async (query, parameters) => {
      calls.push({ query, parameters });
      return [[{ id: 8 }, { id: 13 }]];
    }
  };
  const ids = await loadSupervisorSubStockIds(connection, 42, 3);

  assert.deepEqual(ids, [8, 13]);
  assert.deepEqual(calls[0].parameters, [3, 42, 42]);
  assert.match(calls[0].query, /s\.status = 'Active'/);
  assert.match(calls[0].query, /sub_stock_assignments/);
  assert.match(calls[0].query, /hod_department_assignments/);
});

test('Stock Keeper stock scope comes only from active Sub-Stock assignments', async () => {
  const calls = [];
  const connection = {
    execute: async (query, parameters) => {
      calls.push({ query, parameters });
      return [[{ id: 5 }]];
    }
  };
  const ids = await loadStockkeeperSubStockIds(connection, 27);

  assert.deepEqual(ids, [5]);
  assert.deepEqual(calls[0].parameters, [27, false]);
  assert.match(calls[0].query, /a\.assignment_role = 'storekeeper'/);
  assert.match(calls[0].query, /s\.status = 'Active'/);
});
