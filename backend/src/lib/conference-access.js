export const INTERNAL_CONFERENCING_PERMISSION_SLUG = 'access_internal_conferencing';
export const INTERNAL_CONFERENCING_PERMISSION_SUBJECT = 'Internal Video & Audio Conferencing';

export async function hasInternalConferencingPermission(database, userId) {
  const [rows] = await database.execute(
    `SELECT 1
       FROM permissions p
      WHERE p.action_slug = ?
        AND p.action IN ('read', 'review', 'manage')
        AND p.subject = ?
        AND p.own_user_only = FALSE
        AND (
          EXISTS (
            SELECT 1
              FROM user_permissions up
             WHERE up.user_id = ? AND up.permission_id = p.id
          )
          OR EXISTS (
            SELECT 1
              FROM role_permissions rp
              JOIN user_roles ur ON ur.role_id = rp.role_id
             WHERE ur.user_id = ? AND rp.permission_id = p.id
          )
        )
        AND EXISTS (
          SELECT 1
            FROM permissions mp
           WHERE mp.subject = 'Meeting'
             AND mp.action IN ('read', 'review', 'manage')
             AND mp.own_user_only = FALSE
             AND (
               EXISTS (
                 SELECT 1
                   FROM user_permissions mup
                  WHERE mup.user_id = ? AND mup.permission_id = mp.id
               )
               OR EXISTS (
                 SELECT 1
                   FROM role_permissions mrp
                   JOIN user_roles mur ON mur.role_id = mrp.role_id
                  WHERE mur.user_id = ? AND mrp.permission_id = mp.id
               )
             )
        )
      LIMIT 1`,
    [
      INTERNAL_CONFERENCING_PERMISSION_SLUG,
      INTERNAL_CONFERENCING_PERMISSION_SUBJECT,
      userId, userId, userId, userId
    ]
  );
  return rows.length > 0;
}
