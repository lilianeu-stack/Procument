import { Router } from 'express';
import pool from '../config/db.js';
import { allowRoles } from '../middleware/auth.js';
import { dateFilterClause, parseDateFilter } from '../utils/dates.js';

const router = Router();

router.get('/audit-logs', allowRoles('admin', 'auditor'), async (req, res, next) => {
  try {
    const filter = parseDateFilter(req.query, { created: 'a.created_at' }, { defaultField: 'created' });
    if (filter.error) return res.status(400).json({ message: filter.error });
    const params = [];
    let clause = dateFilterClause(filter, { created: 'a.created_at' }, params);
    const action = String(req.query.action || '').trim().slice(0, 100);
    const entityType = String(req.query.entityType || '').trim().slice(0, 80);
    if (action) {
      clause += ' AND a.action = ?';
      params.push(action);
    }
    if (entityType) {
      clause += ' AND a.entity_type = ?';
      params.push(entityType);
    }
    const [logs] = await pool.query(
      `SELECT a.id, a.user_id AS userId, a.action, a.entity_type AS entityType,
        a.entity_id AS entityId, a.details,
        a.previous_status AS previousStatus, a.new_status AS newStatus,
        a.created_at AS createdAt, u.name AS actor
       FROM audit_logs a LEFT JOIN users u ON u.id = a.user_id
       WHERE 1 = 1 ${clause}
       ORDER BY a.created_at DESC, a.id DESC LIMIT 500`,
      params
    );
    return res.json({ logs });
  } catch (error) { return next(error); }
});

export default router;
