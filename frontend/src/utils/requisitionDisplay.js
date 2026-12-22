import { dateParts } from './dates.js';

function departmentSegment(requisition) {
  const raw = requisition.displayDepartment ?? requisition.departmentName
    ?? requisition.department ?? requisition.department_name;
  if (!raw) return '—';
  return String(raw).trim().replace(/\s+/g, '-').replace(/[^\p{L}\p{N}_-]/gu, '') || '—';
}

// Display-only requisition reference: HHR/<department>/<MM>/<YY>/<0001>.
// The stored PR-... reference stays unchanged so workflow links, emails,
// exports and audits keep resolving to the same record. Prefer the display
// aliases used by APIs so the UI, emails and notifications agree.
export function requisitionDisplayReference(requisition = {}) {
  const supplied = requisition.requisitionDisplayReference || requisition.displayReference;
  if (supplied) return supplied;
  const parts = dateParts(
    requisition.displaySubmittedAt || requisition.submittedAt
      || requisition.displayCreatedAt || requisition.createdAt
  );
  const department = departmentSegment(requisition);
  const month = parts?.month || '—';
  const year = parts?.year?.slice(-2) || '—';
  const sequence = String(
    requisition.displayDepartmentSequence ?? requisition.departmentSequence ?? 1
  ).padStart(4, '0');
  return `HHR/${department}/${month}/${year}/${sequence}`;
}
