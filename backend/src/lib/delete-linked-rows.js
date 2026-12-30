const MAX_KEY_BATCH = 200;

function quoteIdentifier(value) {
  const identifier = String(value);
  if (!/^[A-Za-z0-9_$]+$/.test(identifier)) {
    throw new Error(`Unsupported database identifier: ${identifier}`);
  }
  return `\`${identifier}\``;
}

function comparableValue(value) {
  if (Buffer.isBuffer(value)) return `buffer:${value.toString('base64')}`;
  if (value instanceof Date) return `date:${value.toISOString()}`;
  return value;
}

function tupleKey(values) {
  return JSON.stringify(values.map(comparableValue));
}

function buildDeletePredicate(columns, rowCount) {
  const names = columns.map(quoteIdentifier);
  if (columns.length === 1) {
    return `${names[0]} IN (${Array(rowCount).fill('?').join(', ')})`;
  }
  const tuple = `(${names.join(', ')})`;
  return `${tuple} IN (${Array(rowCount).fill(`(${Array(columns.length).fill('?').join(', ')})`).join(', ')})`;
}

export async function collectDepartmentDeletionPlan(connection, departmentId) {
  const [departments] = await connection.execute(
    'SELECT * FROM departments WHERE id = ? LIMIT 1 FOR UPDATE', [departmentId]
  );
  if (!departments.length) return null;

  const [primaryKeyRows] = await connection.query(`
    SELECT TABLE_NAME AS tableName, COLUMN_NAME AS columnName
      FROM information_schema.KEY_COLUMN_USAGE
     WHERE CONSTRAINT_SCHEMA = DATABASE() AND CONSTRAINT_NAME = 'PRIMARY'
     ORDER BY TABLE_NAME, ORDINAL_POSITION
  `);
  const primaryKeys = new Map();
  for (const row of primaryKeyRows) {
    if (!primaryKeys.has(row.tableName)) primaryKeys.set(row.tableName, []);
    primaryKeys.get(row.tableName).push(row.columnName);
  }

  const [foreignKeyRows] = await connection.query(`
    SELECT TABLE_NAME AS tableName, COLUMN_NAME AS columnName,
           CONSTRAINT_NAME AS constraintName,
           REFERENCED_TABLE_NAME AS referencedTable,
           REFERENCED_COLUMN_NAME AS referencedColumn
      FROM information_schema.KEY_COLUMN_USAGE
     WHERE CONSTRAINT_SCHEMA = DATABASE() AND REFERENCED_TABLE_NAME IS NOT NULL
     ORDER BY TABLE_NAME, CONSTRAINT_NAME, ORDINAL_POSITION
  `);
  const foreignKeysByParent = new Map();
  const foreignKeys = new Map();
  for (const row of foreignKeyRows) {
    const key = `${row.tableName}:${row.constraintName}`;
    if (!foreignKeys.has(key)) {
      foreignKeys.set(key, {
        tableName: row.tableName,
        columns: [],
        referencedTable: row.referencedTable,
        referencedColumns: []
      });
    }
    const foreignKey = foreignKeys.get(key);
    foreignKey.columns.push(row.columnName);
    foreignKey.referencedColumns.push(row.referencedColumn);
  }
  for (const foreignKey of foreignKeys.values()) {
    if (!foreignKeysByParent.has(foreignKey.referencedTable)) {
      foreignKeysByParent.set(foreignKey.referencedTable, []);
    }
    foreignKeysByParent.get(foreignKey.referencedTable).push(foreignKey);
  }

  const nodes = new Map();
  const edges = new Map();
  const pending = [];
  const queued = new Set();
  const addNode = (tableName, row) => {
    const keyColumns = primaryKeys.get(tableName);
    if (!keyColumns?.length) {
      throw new Error(`Cannot safely delete linked rows from ${tableName}: no primary key is defined.`);
    }
    const keyValues = keyColumns.map((column) => row[column]);
    if (keyValues.some((value) => value === undefined || value === null)) {
      throw new Error(`Cannot safely identify a linked row in ${tableName}.`);
    }
    const id = `${tableName}:${tupleKey(keyValues)}`;
    const existing = nodes.get(id);
    if (existing) return { node: existing, added: false };
    const node = { id, tableName, row, keyColumns, keyValues };
    nodes.set(id, node);
    if (!queued.has(id)) {
      queued.add(id);
      pending.push(node);
    }
    return { node, added: true };
  };
  const addEdge = (child, parent) => {
    if (!edges.has(child.id)) edges.set(child.id, new Set());
    edges.get(child.id).add(parent.id);
  };

  const { node: departmentNode } = addNode('departments', departments[0]);

  const [departmentTables] = await connection.query(`
    SELECT c.TABLE_NAME AS tableName
      FROM information_schema.COLUMNS c
      JOIN information_schema.TABLES t
        ON t.TABLE_SCHEMA = c.TABLE_SCHEMA AND t.TABLE_NAME = c.TABLE_NAME
     WHERE c.TABLE_SCHEMA = DATABASE() AND c.COLUMN_NAME = 'department_id'
       AND t.TABLE_TYPE = 'BASE TABLE'
     ORDER BY c.TABLE_NAME
  `);
  for (const { tableName } of departmentTables) {
    const [rows] = await connection.execute(
      `SELECT * FROM ${quoteIdentifier(tableName)} WHERE ${quoteIdentifier('department_id')} = ? FOR UPDATE`,
      [departmentId]
    );
    for (const row of rows) {
      const { node } = addNode(tableName, row);
      addEdge(node, departmentNode);
    }
  }

  const processed = new Set();
  while (pending.length) {
    const current = pending.splice(0, pending.length);
    const byTable = new Map();
    for (const node of current) {
      if (processed.has(node.id)) continue;
      processed.add(node.id);
      if (!byTable.has(node.tableName)) byTable.set(node.tableName, []);
      byTable.get(node.tableName).push(node);
    }

    for (const [parentTable, parentNodes] of byTable) {
      for (const foreignKey of foreignKeysByParent.get(parentTable) || []) {
        const parentsByKey = new Map();
        for (const parent of parentNodes) {
          const values = foreignKey.referencedColumns.map((column) => parent.row[column]);
          if (values.some((value) => value === null || value === undefined)) continue;
          parentsByKey.set(tupleKey(values), parent);
        }
        const entries = Array.from(parentsByKey.entries());

        for (let offset = 0; offset < entries.length; offset += MAX_KEY_BATCH) {
          const batch = entries.slice(offset, offset + MAX_KEY_BATCH);
          const predicate = buildDeletePredicate(foreignKey.columns, batch.length);
          const values = batch.flatMap(([, parent]) =>
            foreignKey.referencedColumns.map((column) => parent.row[column]));
          const [children] = await connection.execute(
            `SELECT * FROM ${quoteIdentifier(foreignKey.tableName)} WHERE ${predicate} FOR UPDATE`,
            values
          );
          for (const childRow of children) {
            const parent = parentsByKey.get(tupleKey(
              foreignKey.columns.map((column) => childRow[column])
            ));
            if (!parent) continue;
            const { node: child } = addNode(foreignKey.tableName, childRow);
            addEdge(child, parent);
          }
        }
      }
    }
  }

  const incomingEdges = new Map(Array.from(nodes.keys(), (id) => [id, 0]));
  for (const parents of edges.values()) {
    for (const parentId of parents) {
      incomingEdges.set(parentId, incomingEdges.get(parentId) + 1);
    }
  }
  const ready = Array.from(incomingEdges)
    .filter(([, edgeCount]) => edgeCount === 0)
    .map(([id]) => id);
  const deletionOrder = [];
  for (let index = 0; index < ready.length; index += 1) {
    const id = ready[index];
    deletionOrder.push(nodes.get(id));
    for (const parentId of edges.get(id) || []) {
      incomingEdges.set(parentId, incomingEdges.get(parentId) - 1);
      if (incomingEdges.get(parentId) === 0) ready.push(parentId);
    }
  }
  if (deletionOrder.length !== nodes.size) {
    throw new Error('Department data contains circular references; deletion was cancelled.');
  }

  const counts = {};
  for (const node of nodes.values()) {
    counts[node.tableName] = (counts[node.tableName] || 0) + 1;
  }
  return { department: departments[0], nodes, deletionOrder, counts };
}

export async function deleteDepartmentDeletionPlan(connection, plan) {
  const userIds = Array.from(plan.nodes.values())
    .filter((node) => node.tableName === 'users')
    .map((node) => node.row.id);
  for (let offset = 0; offset < userIds.length; offset += MAX_KEY_BATCH) {
    const batch = userIds.slice(offset, offset + MAX_KEY_BATCH);
    await connection.execute(
      `DELETE FROM audit_logs WHERE entity_type = 'user' AND entity_id IN (${batch.map(() => '?').join(', ')})`,
      batch.map(String)
    );
  }
  await connection.execute(
    "DELETE FROM audit_logs WHERE entity_type = 'department' AND entity_id = ?",
    [String(plan.department.id)]
  );

  let offset = 0;
  while (offset < plan.deletionOrder.length) {
    const tableName = plan.deletionOrder[offset].tableName;
    let end = offset + 1;
    while (end < plan.deletionOrder.length
      && plan.deletionOrder[end].tableName === tableName
      && end - offset < MAX_KEY_BATCH) {
      end += 1;
    }
    const batch = plan.deletionOrder.slice(offset, end);
    const keyColumns = batch[0].keyColumns;
    const predicate = buildDeletePredicate(keyColumns, batch.length);
    const values = batch.flatMap((node) => node.keyValues);
    await connection.execute(
      `DELETE FROM ${quoteIdentifier(tableName)} WHERE ${predicate}`,
      values
    );
    offset = end;
  }
}
