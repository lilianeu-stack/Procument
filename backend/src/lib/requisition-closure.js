import { createNotification, writeAudit } from './events.js';
import { REQUISITION_STATUS } from '../utils/requisition-status.js';

const CLOSED_STATUSES = new Set([REQUISITION_STATUS.COMPLETED, REQUISITION_STATUS.CANCELLED]);

// A request sent to another user by Procurement is handled once that recipient
// replies. Close it in the same transaction as the response so it cannot stay
// open just because nobody manually changed its status.
export async function closeRequisitionAfterExternalResponse(connection, requisitionId, details = {}) {
  const [[requisition]] = await connection.execute(
    `SELECT r.id, r.reference, r.status, r.title,
            r.requester_id AS requesterId,
            r.forwarded_by_supervisor AS forwardedBySupervisor
       FROM requisitions r WHERE r.id = ? LIMIT 1`,
    [requisitionId]
  );
  if (!requisition || !requisition.forwardedBySupervisor) return false;
  if (CLOSED_STATUSES.has(requisition.status)) return false;

  const previousStatus = requisition.status;
  const [updated] = await connection.execute(
    `UPDATE requisitions
        SET status = ?, completed_at = UTC_TIMESTAMP()
      WHERE id = ? AND status NOT IN (?, ?)`,
    [REQUISITION_STATUS.COMPLETED, requisitionId, REQUISITION_STATUS.COMPLETED, REQUISITION_STATUS.CANCELLED]
  );
  if (!updated.affectedRows) return false;

  const info = {
    ...details,
    reference: requisition.reference,
    title: requisition.title,
    previousStatus,
    newStatus: REQUISITION_STATUS.COMPLETED
  };
  await connection.execute(
    `INSERT INTO requisition_activity
       (requisition_id, user_id, action, details, previous_status, new_status)
     VALUES (?, NULL, 'closed_after_external_response', ?, ?, ?)`,
    [requisitionId, JSON.stringify(info), previousStatus, REQUISITION_STATUS.COMPLETED]
  );
  await writeAudit(
    connection,
    details.userId || null,
    'requisition_closed_after_external_response',
    'requisition',
    requisitionId,
    info,
    { previousStatus, newStatus: REQUISITION_STATUS.COMPLETED }
  );

  const requesterLink = `#/requester/My%20Procurement%20Requests?request=${requisitionId}`;
  await createNotification(
    connection,
    requisition.requesterId,
    'Request completed',
    `${requisition.reference}${requisition.title ? ` · ${requisition.title}` : ''} was handled by the recipient and is now closed.`,
    requesterLink,
    'requisition'
  );

  const [managers] = await connection.execute(
    "SELECT id FROM users WHERE active = TRUE AND role IN ('admin', 'procurement')"
  );
  const procurementLink = `#/admin/${encodeURIComponent('Requests Received from Departments')}?view=${requisitionId}&request=${requisitionId}`;
  for (const manager of managers) {
    await createNotification(
      connection,
      manager.id,
      'Request closed after response',
      `${requisition.reference} was closed because the recipient responded.`,
      procurementLink,
      'requisition'
    );
  }

  return true;
}
