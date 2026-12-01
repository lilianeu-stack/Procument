import { dateParts } from './dates.js';

function departmentSegment(requisition) {
  const raw = requisition.displayDepartment ?? requisition.departmentName
    ?? requisition.department ?? requisition.department_name;
  if (!raw) return '—';
  return String(raw).trim().replace(/\s+/g, '-').replace(/[^\p{L}\p{N}_-]/gu, '') || '—';
}

// Display-only requisition reference: HHR/<department>/<MM>/<YY>/<0001>.
// The stored PR-... reference stays unchanged so workflow links, emails,
// exports and audits keep resolving to the same record. When the API supplies
// displayReference we use it verbatim so the UI, emails and notifications agree.
export function requisitionDisplayReference(requisition = {}) {
  if (requisition.displayReference) return requisition.displayReference;
  const parts = dateParts(requisition.submittedAt || requisition.createdAt);
  const department = departmentSegment(requisition);
  const month = parts?.month || '—';
  const year = parts?.year?.slice(-2) || '—';
  const sequence = String(requisition.departmentSequence || 1).padStart(4, '0');
  return `HHR/${department}/${month}/${year}/${sequence}`;
}
