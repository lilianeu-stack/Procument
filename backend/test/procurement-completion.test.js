import assert from 'node:assert/strict';
import test from 'node:test';
import { completeProcurementWorkflow } from '../src/lib/procurement-completion.js';

function executorWith(results) {
  const calls = [];
  return {
    calls,
    async execute(sql, params) {
      calls.push({ sql, params });
      if (sql.includes('FROM payment_requests\n      WHERE requisition_id')) {
        return [[{ count: results.outstandingPayments }]];
      }
      if (sql.includes('FROM purchase_orders po\n       JOIN rfqs')) {
        return [[{ count: results.outstandingOrders }]];
      }
      if (sql.includes('FROM rfqs') && sql.includes('status =')) {
        return [[{ id: 12 }]];
      }
      if (sql.includes('FROM purchase_orders') && sql.includes('COUNT(*)')) {
        return [[{ count: results.outstandingOrders }]];
      }
      return [{ affectedRows: 1 }];
    }
  };
}

test('procurement requests and RFQs are completed only after all linked payments are completed', async () => {
  const pending = executorWith({ outstandingPayments: 1, outstandingOrders: 0 });
  const pendingResult = await completeProcurementWorkflow(pending, { requisitionId: 7 });

  assert.equal(pendingResult.requisitionCompleted, false);
  assert.equal(pending.calls.some(({ sql }) => sql.includes("SET status = 'Completed'")), false);

  const unpaidOrder = executorWith({ outstandingPayments: 0, outstandingOrders: 1 });
  const unpaidOrderResult = await completeProcurementWorkflow(unpaidOrder, { requisitionId: 7 });

  assert.equal(unpaidOrderResult.requisitionCompleted, false);
  assert.equal(unpaidOrder.calls.some(({ sql }) => sql.includes("SET status = 'Completed'")), false);

  const paid = executorWith({ outstandingPayments: 0, outstandingOrders: 0 });
  const completedResult = await completeProcurementWorkflow(paid, { requisitionId: 7 });

  assert.equal(completedResult.requisitionCompleted, true);
  assert.deepEqual(completedResult.completedRfqIds, [12]);
  assert.equal(paid.calls.some(({ sql }) => sql.includes("UPDATE requisitions")
    && sql.includes("SET status = 'Completed'")), true);
  assert.equal(paid.calls.some(({ sql }) => sql.includes("UPDATE rfqs")
    && sql.includes("SET status = 'Completed'")), true);
});
