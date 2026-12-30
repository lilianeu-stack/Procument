import { createNotification } from '../lib/events.js';

export async function notifyStockManagers(connection, { title, body, link, metadata = {} }) {
  const [users] = await connection.execute(
    `SELECT DISTINCT u.id
       FROM users u
      WHERE u.active = TRUE AND (
        EXISTS (
          SELECT 1 FROM user_permissions up
          JOIN permissions p ON p.id = up.permission_id
          WHERE up.user_id = u.id AND p.action = 'manage' AND p.subject = 'Stock Management'
        ) OR EXISTS (
          SELECT 1 FROM user_roles ur
          JOIN role_permissions rp ON rp.role_id = ur.role_id
          JOIN permissions p ON p.id = rp.permission_id
          WHERE ur.user_id = u.id AND p.action = 'manage' AND p.subject = 'Stock Management'
        )
      )
      ORDER BY u.id`
  );
  for (const user of users) {
    await createNotification(connection, user.id, title, body, link, 'stock_request', metadata);
  }
}
