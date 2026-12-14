import dotenv from 'dotenv';
import { fileURLToPath } from 'node:url';

// Load backend/.env explicitly, then import database modules so they see it.
dotenv.config({ path: fileURLToPath(new URL('../../.env', import.meta.url)) });

// Applies the committee-majority rule to RFQs whose decisions were submitted
// before the rule existed: when at least half of the committee members have
// accepted Procurement's recommendation, the RFQ is awarded, the purchase
// order is prepared (Pending approval) and Procurement is notified.
async function main() {
  const { default: pool } = await import('../config/db.js');
  const { applyCommitteeMajority } = await import('../routes/committee-review.js');
  try {
    const [rfqs] = await pool.execute(
      `SELECT f.id AS rfqId, f.reference,
          (SELECT r.id FROM rfq_committee_reviews r
            WHERE r.rfq_id = f.id AND r.recommended_supplier_id IS NOT NULL
            ORDER BY r.id DESC LIMIT 1) AS reviewId
         FROM rfqs f
        WHERE f.status IN ('Sent', 'Evaluating')
          AND EXISTS (SELECT 1 FROM rfq_committee_reviews r2
                       WHERE r2.rfq_id = f.id AND r2.recommended_supplier_id IS NOT NULL)
        ORDER BY f.id`
    );
    const [managers] = await pool.execute(
      "SELECT id FROM users WHERE active = TRUE AND role IN ('admin', 'procurement')"
    );
    if (!rfqs.length) console.log('[ INFO ] No RFQ is waiting on a committee majority.');
    for (const rfq of rfqs) {
      const connection = await pool.getConnection();
      try {
        await connection.beginTransaction();
        const result = await applyCommitteeMajority(connection, { id: rfq.reviewId, rfqId: rfq.rfqId }, managers);
        await connection.commit();
        if (!result) {
          console.log(`[ INFO ] ${rfq.reference}: majority not reached yet.`);
        } else if (result.purchaseOrder) {
          console.log(`[ OK ] ${rfq.reference}: awarded to ${result.supplier} (${result.accepted} of ${result.total} accepted); purchase order ${result.purchaseOrder.reference} is pending approval.`);
        } else {
          console.log(`[ WARN ] ${rfq.reference}: awarded to ${result.supplier} but no purchase order was created: ${result.purchaseOrderError || 'unknown reason'}`);
        }
      } catch (error) {
        await connection.rollback();
        console.error(`[ ERROR ] ${rfq.reference}: ${error.message}`);
        process.exitCode = 1;
      } finally {
        connection.release();
      }
    }
  } finally {
    await pool.end();
  }
}

try {
  await main();
} catch (error) {
  process.exitCode = 1;
  console.error(`[ ERROR ] ${error.message}`);
}
