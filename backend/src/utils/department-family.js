// Departments are nested (a sub-department has a parent_id). A Head of
// Department covers the whole family: the Department itself, the Departments
// above it and the sub-departments below it. These helpers resolve that family
// so a request raised in a parent Department can reach a HOD placed in one of
// its sub-departments, and vice versa.

const MAX_DEPTH = 10;

// Ids ordered by closeness: the Department itself, then its ancestors (nearest
// first), then its sub-departments (nearest first).
export async function departmentFamilyIds(connection, departmentId) {
  const id = Number(departmentId);
  if (!Number.isInteger(id) || id < 1) return [];
  const [rows] = await connection.execute(
    `WITH RECURSIVE up AS (
       SELECT id, parent_id, 0 AS distance FROM departments WHERE id = ?
       UNION ALL
       SELECT d.id, d.parent_id, up.distance + 1 FROM departments d
         JOIN up ON d.id = up.parent_id WHERE up.distance < ${MAX_DEPTH}
     ), down AS (
       SELECT id, 0 AS distance FROM departments WHERE id = ?
       UNION ALL
       SELECT d.id, down.distance + 1 FROM departments d
         JOIN down ON d.parent_id = down.id WHERE down.distance < ${MAX_DEPTH}
     )
     SELECT id, MIN(distance) AS distance FROM (
       SELECT id, distance FROM up
       UNION ALL
       SELECT id, distance + 100 FROM down
     ) family GROUP BY id ORDER BY distance, id`,
    [id, id]
  );
  return rows.map((row) => Number(row.id));
}

// Every Department a HOD is responsible for: the family of their own
// Department and of each Department explicitly assigned to them.
export async function hodDepartmentIds(connection, userId, primaryDepartmentId) {
  const [rows] = await connection.execute(
    `WITH RECURSIVE base AS (
       SELECT id FROM departments WHERE id = ?
       UNION
       SELECT hda.department_id FROM hod_department_assignments hda WHERE hda.user_id = ?
     ), up AS (
       SELECT d.id, d.parent_id, 0 AS distance FROM departments d JOIN base ON base.id = d.id
       UNION ALL
       SELECT d.id, d.parent_id, up.distance + 1 FROM departments d
         JOIN up ON d.id = up.parent_id WHERE up.distance < ${MAX_DEPTH}
     ), down AS (
       SELECT d.id, 0 AS distance FROM departments d JOIN base ON base.id = d.id
       UNION ALL
       SELECT d.id, down.distance + 1 FROM departments d
         JOIN down ON d.parent_id = down.id WHERE down.distance < ${MAX_DEPTH}
     )
     SELECT id FROM up UNION SELECT id FROM down`,
    [Number(primaryDepartmentId) || 0, Number(userId) || 0]
  );
  return rows.map((row) => Number(row.id));
}

export function placeholderList(values) {
  return values.map(() => '?').join(',');
}
