import { createNotificationRecord } from '../services/notification-service.js';

export async function writeAudit(connection, userId, action, entityType, entityId, details = {}, status = {}) {
  await connection.execute(
    `INSERT INTO audit_logs
       (user_id, action, entity_type, entity_id, details, previous_status, new_status)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [
      userId || null,
      action,
      entityType,
      String(entityId),
      JSON.stringify(details),
      status.previousStatus || null,
      status.newStatus || null
    ]
  );
}

// Sends the same notification to every active user holding one of the given
// roles. Notices are never broadcast to everyone: Finance, Supervisors or
// Requesters must not receive Procurement's or the Stock Keeper's updates.
export async function notifyRoles(connection, roles, title, body, link = null, category = 'general', metadata = {}) {
  const wanted = [...new Set((Array.isArray(roles) ? roles : [roles]).filter(Boolean))];
  if (!wanted.length) return [];
  const [users] = await connection.query(
    'SELECT id FROM users WHERE active = TRUE AND role IN (?)',
    [wanted]
  );
  const created = [];
  for (const user of users) {
    created.push(await createNotification(connection, user.id, title, body, link, category, metadata));
  }
  return created;
}

// Existing call sites use the original five positional arguments. The optional
// metadata argument carries the structured fields used by the notification
// center; category remains the module sub-type for backward compatibility.
export async function createNotification(
  connection, userId, title, body, link = null, category = 'general', metadata = {}
) {
  return createNotificationRecord(connection, {
    ...metadata,
    userId,
    title,
    body,
    link,
    category
  });
}
