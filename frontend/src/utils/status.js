// Single source of truth for requisition status labels and badge tones.
// Short legacy values (Pending / Approved / Rejected / In procurement) are kept
// unchanged so existing Administrator screens keep their familiar wording.

export const STATUS_LABELS = {
  Draft: 'Draft',
  Submitted: 'Submitted',
  'Pending Supervisor Review': 'Pending Supervisor Review',
  'Pending Supervisor Approval': 'Pending Supervisor Review',
  'Information Required': 'Information Required',
  'Forwarded to Head of Department': 'Forwarded to Head of Department',
  'Pending HOD Review': 'Pending HOD Review',
  'Returned by HOD for Clarification': 'Returned by HOD for Clarification',
  'HOD Approved - Sent to Procurement': 'HOD Approved - Sent to Procurement',
  'HOD Approved - Sent to Finance': 'HOD Approved - Sent to Finance',
  'HOD Rejected': 'HOD Rejected',
  'Approved by Supervisor': 'Approved by Supervisor',
  'Rejected by Supervisor': 'Rejected by Supervisor',
  'Awaiting Stock Verification': 'Awaiting Stock Verification',
  'Stock Fully Available': 'Stock Fully Available',
  'Stock Partially Available': 'Stock Partially Available',
  'Stock Not Available': 'Stock Not Available',
  'Clarification Requested': 'Clarification Requested',
  'Awaiting Stock Issue': 'Awaiting Stock Issue',
  'Forwarded to Procurement': 'Forwarded to Procurement',
  'Under Procurement Review': 'Under Procurement Review',
  'Procurement Approved': 'Procurement Approved',
  'Procurement Rejected': 'Procurement Rejected',
  'Finance Approved': 'Finance Accepted',
  Processing: 'Processing',
  Completed: 'Completed',
  'Payment Completed': 'Payment Completed',
  'Partially Paid': 'Partially Paid',
  'Awaiting Payment Confirmation': 'Awaiting Recipient Confirmation',
  'Payment Disputed': 'Payment Disputed',
  Cancelled: 'Cancelled',
  // Legacy / generic values still used outside the portals.
  Pending: 'Pending',
  Approved: 'Approved',
  Accepted: 'Accepted',
  Rejected: 'Rejected',
  'In procurement': 'In procurement',
  'Pending approval': 'Pending approval',
  'Low stock': 'Low stock',
  // Stock Keeper register states. These are derived from the routed request's
  // decision and physical issue history, not stored over the Supervisor's status.
  'New Request': 'New Request',
  'Pending Stock Keeper Review': 'Pending Stock Keeper Review',
  'Forwarded to Stock Keeper': 'Forwarded to Stock Keeper',
  'Accepted by Stock Keeper': 'Accepted by Stock Keeper',
  'Rejected by Stock Keeper': 'Rejected by Stock Keeper',
  'Not Available': 'Not Available',
  'Partially Issued': 'Partially Issued',
  'Fully Issued / Completed': 'Fully Issued / Completed',
  'Returned to Supervisor': 'Returned to Supervisor',
  Paid: 'Paid',
  Issued: 'Issued',
  Received: 'Received',
  Sent: 'Sent',
  Evaluating: 'Evaluating',
  Awarded: 'Awarded',
  Active: 'Active',
  Inactive: 'Inactive'
};

export const STATUS_TONES = {
  Draft: 'slate',
  Submitted: 'blue',
  'Pending Supervisor Review': 'amber',
  'Pending Supervisor Approval': 'amber',
  'Information Required': 'orange',
  'Forwarded to Head of Department': 'indigo',
  'Pending HOD Review': 'amber',
  'Returned by HOD for Clarification': 'orange',
  'HOD Approved - Sent to Procurement': 'emerald',
  'HOD Approved - Sent to Finance': 'emerald',
  'HOD Rejected': 'red',
  'Approved by Supervisor': 'emerald',
  'Rejected by Supervisor': 'red',
  'Awaiting Stock Verification': 'amber',
  'Stock Fully Available': 'emerald',
  'Stock Partially Available': 'orange',
  'Stock Not Available': 'red',
  'Clarification Requested': 'orange',
  'Awaiting Stock Issue': 'indigo',
  'Forwarded to Procurement': 'indigo',
  'Under Procurement Review': 'blue',
  'Procurement Approved': 'emerald',
  'Procurement Rejected': 'red',
  'Finance Approved': 'emerald',
  Processing: 'blue',
  Completed: 'emerald',
  'Payment Completed': 'emerald',
  'Partially Paid': 'orange',
  'Awaiting Payment Confirmation': 'amber',
  'Payment Disputed': 'red',
  Cancelled: 'slate',
  Pending: 'amber',
  Approved: 'emerald',
  Accepted: 'emerald',
  Rejected: 'red',
  'In procurement': 'indigo',
  'Pending approval': 'amber',
  'Low stock': 'amber',
  'New Request': 'blue',
  'Pending Stock Keeper Review': 'amber',
  'Forwarded to Stock Keeper': 'blue',
  'Accepted by Stock Keeper': 'emerald',
  'Rejected by Stock Keeper': 'red',
  'Not Available': 'red',
  'Partially Issued': 'orange',
  'Fully Issued / Completed': 'emerald',
  'Returned to Supervisor': 'rose',
  Paid: 'emerald',
  Issued: 'indigo',
  Received: 'emerald',
  Sent: 'blue',
  Evaluating: 'amber',
  Awarded: 'emerald',
  Active: 'emerald',
  Inactive: 'slate'
};

export const BADGE_TONES = {
  slate: 'border-slate-200 bg-slate-50 text-black',
  blue: 'border-blue-200 bg-blue-50 text-black',
  indigo: 'border-indigo-200 bg-indigo-50 text-black',
  amber: 'border-amber-300 bg-amber-50 text-black',
  orange: 'border-orange-300 bg-orange-50 text-black',
  emerald: 'border-emerald-300 bg-emerald-50 text-black',
  green: 'border-green-300 bg-green-50 text-black',
  red: 'border-red-300 bg-red-50 text-black',
  rose: 'border-rose-300 bg-rose-50 text-black'
};

export function statusLabel(value) {
  if (!value) return 'Draft';
  return STATUS_LABELS[value] || String(value);
}

export function paymentDocumentStatus(value) {
  if (['Finance Approved', 'Payment Completed'].includes(value)) return 'Completed';
  if (['Finance Rejected', 'Petty Cash Rejected'].includes(value)) return 'Rejected';
  if (value === 'Payment Disputed') return 'Payment Disputed';
  if (value === 'Cancelled') return 'Cancelled';
  return 'Pending';
}

export function statusTone(value) {
  return STATUS_TONES[value] || 'slate';
}

export function badgeTone(tone) {
  return BADGE_TONES[tone] || BADGE_TONES.slate;
}

export const SUPERVISOR_PENDING = 'Pending Supervisor Review';
export const APPROVED_STATUSES = [
  'HOD Approved - Sent to Procurement', 'HOD Approved - Sent to Finance',
  'Approved by Supervisor', 'Forwarded to Procurement'
];
export const APPROVED_STATUS_FILTER = APPROVED_STATUSES.join(',');
export const REJECTED_STATUS_FILTER = 'HOD Rejected,Rejected by Supervisor';

export const REQUEST_STATUS_OPTIONS = [
  'Draft',
  'Submitted',
  'Pending Supervisor Review',
  'Pending Supervisor Approval',
  'Information Required',
  'Forwarded to Head of Department',
  'Pending HOD Review',
  'Returned by HOD for Clarification',
  'HOD Approved - Sent to Procurement',
  'HOD Approved - Sent to Finance',
  'HOD Rejected',
  'Approved by Supervisor',
  'Rejected by Supervisor',
  'Awaiting Stock Verification',
  'Stock Fully Available',
  'Stock Partially Available',
  'Stock Not Available',
  'Clarification Requested',
  'Awaiting Stock Issue',
  'Forwarded to Procurement',
  'Under Procurement Review',
  'Procurement Approved',
  'Procurement Rejected',
  'Processing',
  'Completed',
  'Cancelled'
];

// Map human-friendly query values to the exact values the API expects.
const STATUS_ALIASES = {
  all: '',
  pending: `${SUPERVISOR_PENDING},Pending Supervisor Approval`,
  information: 'Information Required',
  approved: APPROVED_STATUS_FILTER,
  rejected: REJECTED_STATUS_FILTER,
  forwarded: 'Forwarded to Procurement',
  review: 'Under Procurement Review',
  completed: 'Completed',
  submitted: 'Submitted',
  draft: 'Draft'
};

export function normalizeStatus(value) {
  const raw = String(value || '').trim();
  if (!raw || raw === 'all') return '';
  const lower = raw.toLowerCase();
  if (['approved group', 'approved-group', 'approved forwarded', 'approved or forwarded'].includes(lower)) {
    return APPROVED_STATUS_FILTER;
  }
  if (raw.includes(',')) {
    return raw.split(',').map((part) => normalizeStatus(part)).filter(Boolean).join(',');
  }
  return STATUS_ALIASES[lower] || raw;
}

export function isPendingApproval(status) {
  return status === SUPERVISOR_PENDING || status === 'Pending Supervisor Approval';
}

export function isDraft(status) {
  return status === 'Draft';
}

export function isInformationRequired(status) {
  return status === 'Information Required';
}

export function isReturnedByHod(status) {
  return status === 'Returned by HOD for Clarification';
}

export function isCompletedRequest(status) {
  return ['Completed', 'Procurement Approved', 'Procurement Rejected', 'Cancelled'].includes(status);
}

export function decisionLabel(decision) {
  return decision || '—';
}

export function decisionTone(decision) {
  if (decision === 'Approve') return 'emerald';
  if (decision === 'Reject') return 'red';
  if (decision === 'Request Information') return 'amber';
  return 'slate';
}
