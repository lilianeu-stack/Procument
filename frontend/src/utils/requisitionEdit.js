// Shared rules for the Supervisor-owned request correction window. The backend
// applies the same status/lock rules; these helpers only decide which controls
// the UI may show and how clearly the locked state is described.

export const EDITABLE_REQUEST_STATUSES = [
  'Draft',
  'Submitted',
  'Pending Supervisor Review',
  'Pending Supervisor Approval',
  'Information Required',
  'Forwarded to Head of Department',
  'Pending HOD Review',
  'Returned by HOD for Clarification'
];

export const HOD_APPROVED_STATUSES = [
  'HOD Approved - Sent to Procurement',
  'HOD Approved - Sent to Finance',
  'Forwarded to Procurement',
  'Under Procurement Review',
  'Under Finance Review',
  'Pending Finance Review',
  'Finance Approved',
  'Finance Rejected',
  'Sent to Petty Cash',
  'Pending Petty Cash Acceptance',
  'Petty Cash Accepted',
  'Payment in Progress',
  'Partially Paid',
  'Payment Completed',
  'Petty Cash Rejected',
  'Procurement Approved',
  'Procurement Rejected',
  'Processing',
  'Awaiting Stock Issue',
  'Partially Issued',
  'Completed'
];

export function isHodApproved(requisition) {
  if (!requisition) return false;
  return Boolean(requisition.editLockedAt) || HOD_APPROVED_STATUSES.includes(requisition.status);
}

export function canEditRequisition(requisition, user = null) {
  if (!requisition || isHodApproved(requisition)) return false;
  if (!EDITABLE_REQUEST_STATUSES.includes(requisition.status)) return false;
  if (requisition.requesterId != null && user?.id != null
    && Number(requisition.requesterId) !== Number(user.id)) return false;
  return true;
}
