export async function loadSupervisorSubStockIds(connection, userId, departmentId) {
  const [rows] = await connection.execute(
    `SELECT DISTINCT s.id
       FROM sub_stocks s
      WHERE s.status = 'Active'
        AND (
          s.department_id = ?
          OR EXISTS (
            SELECT 1 FROM sub_stock_assignments a
             WHERE a.sub_stock_id = s.id AND a.user_id = ?
               AND a.assignment_role = 'supervisor'
          )
          OR s.department_id IN (
            SELECT hda.department_id FROM hod_department_assignments hda WHERE hda.user_id = ?
          )
        )
      ORDER BY s.id`,
    [departmentId || 0, userId, userId]
  );
  return rows.map((row) => Number(row.id));
}
