export async function completeProcurementWorkflow(connection, { requisitionId, purchaseOrderId }) {
  let linkedRequisitionId = Number(requisitionId) || null;

  if (!linkedRequisitionId && purchaseOrderId) {
    const [[order]] = await connection.execute(
      `SELECT rf.requisition_id AS requisitionId
         FROM purchase_orders po
         JOIN rfqs rf ON rf.id = po.rfq_id
        WHERE po.id = ?`,
      [purchaseOrderId]
    );
    linkedRequisitionId = Number(order?.requisitionId) || null;
  }

  if (!linkedRequisitionId) return { requisitionCompleted: false, completedRfqIds: [] };

  await connection.execute('SELECT id FROM requisitions WHERE id = ? FOR UPDATE', [linkedRequisitionId]);
  const [[outstandingPayments]] = await connection.execute(
    `SELECT COUNT(*) AS count
       FROM payment_requests
      WHERE requisition_id = ? AND status <> 'Payment Completed'`,
    [linkedRequisitionId]
  );
  const [[outstandingOrders]] = await connection.execute(
    `SELECT COUNT(*) AS count
       FROM purchase_orders po
       JOIN rfqs rf ON rf.id = po.rfq_id
      WHERE rf.requisition_id = ?
        AND (
          NOT EXISTS (
            SELECT 1 FROM payment_requests pr WHERE pr.purchase_order_id = po.id
          )
          OR EXISTS (
            SELECT 1 FROM payment_requests pr
             WHERE pr.purchase_order_id = po.id AND pr.status <> 'Payment Completed'
          )
        )`,
    [linkedRequisitionId]
  );
  const requisitionCompleted = Number(outstandingPayments?.count || 0) === 0
    && Number(outstandingOrders?.count || 0) === 0;
  if (!requisitionCompleted) return { requisitionCompleted: false, completedRfqIds: [] };

  await connection.execute(
    `UPDATE requisitions
        SET status = 'Completed', completed_at = COALESCE(completed_at, NOW())
      WHERE id = ?`,
    [linkedRequisitionId]
  );

  const [rfqs] = await connection.execute(
    `SELECT id FROM rfqs
      WHERE requisition_id = ? AND status = 'Awarded'
      ORDER BY id FOR UPDATE`,
    [linkedRequisitionId]
  );
  const completedRfqIds = [];
  for (const rfq of rfqs) {
    const [[outstandingOrders]] = await connection.execute(
      `SELECT COUNT(*) AS count
         FROM purchase_orders po
        WHERE po.rfq_id = ?
          AND (
            NOT EXISTS (
              SELECT 1 FROM payment_requests pr WHERE pr.purchase_order_id = po.id
            )
            OR EXISTS (
              SELECT 1 FROM payment_requests pr
               WHERE pr.purchase_order_id = po.id AND pr.status <> 'Payment Completed'
            )
          )`,
      [rfq.id]
    );
    if (Number(outstandingOrders?.count || 0) > 0) continue;

    await connection.execute(
      `UPDATE rfqs SET status = 'Completed', closed_at = COALESCE(closed_at, NOW())
        WHERE id = ? AND status = 'Awarded'`,
      [rfq.id]
    );
    completedRfqIds.push(Number(rfq.id));
  }

  return { requisitionCompleted, completedRfqIds };
}
