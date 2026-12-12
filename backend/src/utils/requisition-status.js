export const REQUISITION_STATUS = {
  DRAFT: 'Draft',
  SUBMITTED: 'Submitted',
  PENDING: 'Pending Supervisor Review',
  INFORMATION: 'Information Required',
  APPROVED: 'Approved by Supervisor',
  REJECTED: 'Rejected by Supervisor',
  FORWARDED_TO_HOD: 'Forwarded to Head of Department',
  PENDING_HOD_REVIEW: 'Pending HOD Review',
  RETURNED_BY_HOD: 'Returned by HOD for Clarification',
  HOD_APPROVED_PROCUREMENT: 'HOD Approved - Sent to Procurement',
  HOD_APPROVED_FINANCE: 'HOD Approved - Sent to Finance',
  HOD_REJECTED: 'HOD Rejected',
  FORWARDED: 'Forwarded to Procurement',
  UNDER_REVIEW: 'Under Procurement Review',
  UNDER_FINANCE_REVIEW: 'Under Finance Review',
  PENDING_FINANCE_REVIEW: 'Pending Finance Review',
  RETURNED_FOR_CLARIFICATION: 'Returned for Clarification',
  FINANCE_APPROVED: 'Finance Approved',
  FINANCE_REJECTED: 'Finance Rejected',
  SENT_TO_PETTY_CASH: 'Sent to Petty Cash',
  PENDING_PETTY_CASH_ACCEPTANCE: 'Pending Petty Cash Acceptance',
  PETTY_CASH_ACCEPTED: 'Petty Cash Accepted',
  PAYMENT_IN_PROGRESS: 'Payment in Progress',
  PARTIALLY_PAID: 'Partially Paid',
  PAYMENT_COMPLETED: 'Payment Completed',
  PETTY_CASH_REJECTED: 'Petty Cash Rejected',
  PROCUREMENT_APPROVED: 'Procurement Approved',
  PROCUREMENT_REJECTED: 'Procurement Rejected',
  PROCESSING: 'Processing',
  AWAITING_STOCK_VERIFICATION: 'Awaiting Stock Verification',
  STOCK_FULLY_AVAILABLE: 'Stock Fully Available',
  STOCK_PARTIALLY_AVAILABLE: 'Stock Partially Available',
  STOCK_NOT_AVAILABLE: 'Stock Not Available',
  CLARIFICATION_REQUESTED: 'Clarification Requested',
  AWAITING_STOCK_ISSUE: 'Awaiting Stock Issue',
  PARTIALLY_ISSUED: 'Partially Issued',
  RETURNED_TO_SUPERVISOR: 'Returned to Supervisor',
  COMPLETED: 'Completed',
  CANCELLED: 'Cancelled'
};

export const STATUS_LABELS = {
  [REQUISITION_STATUS.DRAFT]: 'Draft',
  [REQUISITION_STATUS.SUBMITTED]: 'Submitted',
  [REQUISITION_STATUS.PENDING]: 'Pending Supervisor Review',
  [REQUISITION_STATUS.INFORMATION]: 'Information Required',
  [REQUISITION_STATUS.APPROVED]: 'Approved by Supervisor',
  [REQUISITION_STATUS.REJECTED]: 'Rejected by Supervisor',
  [REQUISITION_STATUS.FORWARDED_TO_HOD]: 'Forwarded to Head of Department',
  [REQUISITION_STATUS.PENDING_HOD_REVIEW]: 'Pending HOD Review',
  [REQUISITION_STATUS.RETURNED_BY_HOD]: 'Returned by HOD for Clarification',
  [REQUISITION_STATUS.HOD_APPROVED_PROCUREMENT]: 'HOD Approved – Sent to Procurement',
  [REQUISITION_STATUS.HOD_APPROVED_FINANCE]: 'HOD Approved – Sent to Finance',
  [REQUISITION_STATUS.HOD_REJECTED]: 'HOD Rejected',
  [REQUISITION_STATUS.FORWARDED]: 'Forwarded to Procurement',
  [REQUISITION_STATUS.UNDER_REVIEW]: 'Under Procurement Review',
  [REQUISITION_STATUS.UNDER_FINANCE_REVIEW]: 'Under Finance Review',
  [REQUISITION_STATUS.PENDING_FINANCE_REVIEW]: 'Pending Finance Review',
  [REQUISITION_STATUS.RETURNED_FOR_CLARIFICATION]: 'Returned for Clarification',
  [REQUISITION_STATUS.FINANCE_APPROVED]: 'Finance Approved',
  [REQUISITION_STATUS.FINANCE_REJECTED]: 'Finance Rejected',
  [REQUISITION_STATUS.SENT_TO_PETTY_CASH]: 'Sent to Petty Cash',
  [REQUISITION_STATUS.PENDING_PETTY_CASH_ACCEPTANCE]: 'Pending Petty Cash Acceptance',
  [REQUISITION_STATUS.PETTY_CASH_ACCEPTED]: 'Petty Cash Accepted',
  [REQUISITION_STATUS.PAYMENT_IN_PROGRESS]: 'Payment in Progress',
  [REQUISITION_STATUS.PARTIALLY_PAID]: 'Partially Paid',
  [REQUISITION_STATUS.PAYMENT_COMPLETED]: 'Payment Completed',
  [REQUISITION_STATUS.PETTY_CASH_REJECTED]: 'Petty Cash Rejected',
  [REQUISITION_STATUS.PROCUREMENT_APPROVED]: 'Procurement Approved',
  [REQUISITION_STATUS.PROCUREMENT_REJECTED]: 'Procurement Rejected',
  [REQUISITION_STATUS.PROCESSING]: 'Processing',
  [REQUISITION_STATUS.AWAITING_STOCK_VERIFICATION]: 'Awaiting Stock Verification',
  [REQUISITION_STATUS.STOCK_FULLY_AVAILABLE]: 'Stock Fully Available',
  [REQUISITION_STATUS.STOCK_PARTIALLY_AVAILABLE]: 'Stock Partially Available',
  [REQUISITION_STATUS.STOCK_NOT_AVAILABLE]: 'Stock Not Available',
  [REQUISITION_STATUS.CLARIFICATION_REQUESTED]: 'Clarification Requested',
  [REQUISITION_STATUS.AWAITING_STOCK_ISSUE]: 'Awaiting Stock Issue',
  [REQUISITION_STATUS.PARTIALLY_ISSUED]: 'Partially Issued',
  [REQUISITION_STATUS.RETURNED_TO_SUPERVISOR]: 'Returned to Supervisor',
  [REQUISITION_STATUS.COMPLETED]: 'Completed',
  [REQUISITION_STATUS.CANCELLED]: 'Cancelled',
  Pending: 'Pending (legacy)',
  Approved: 'Approved (legacy)',
  Rejected: 'Rejected (legacy)',
  'In procurement': 'In procurement'
};

export function statusLabel(status) {
  return STATUS_LABELS[status] || status || 'Draft';
}

// Statuses that Procurement can act on after routing or HOD authorization.
// Department requests still require an explicit Supervisor-forwarded or
// HOD-approved Procurement marker in the consuming endpoints.
// The short `Approved` value is a legacy status kept for historical records that
// were created by the Administrator-side workflow before the Department portals.
export const PROCUREMENT_READY_STATUSES = [
  REQUISITION_STATUS.FORWARDED,
  REQUISITION_STATUS.HOD_APPROVED_PROCUREMENT,
  REQUISITION_STATUS.UNDER_REVIEW,
  // A request already being processed (an earlier RFQ was sent) can still get
  // another RFQ, for example after a failed or cancelled round.
  'In procurement',
  'Approved'
];


// Groups used by the received-requests statistics and card filters. Legacy
// labels remain included so historical forwarded records are not lost.
export const RECEIVED_STATUS_GROUPS = {
  new: [REQUISITION_STATUS.FORWARDED, REQUISITION_STATUS.HOD_APPROVED_PROCUREMENT, 'Approved'],
  underReview: [REQUISITION_STATUS.UNDER_REVIEW],
  processing: [REQUISITION_STATUS.PROCESSING, REQUISITION_STATUS.PROCUREMENT_APPROVED],
  completed: [REQUISITION_STATUS.COMPLETED],
  rejected: [REQUISITION_STATUS.PROCUREMENT_REJECTED, 'Rejected']
};

// A Department request is only visible to Procurement once its forwarding
// action completed. The forwarded_by_supervisor column is the authoritative
// marker; the status is only the workflow label.
export function isForwardedToProcurement(row) {
  return Boolean(row && (
    row.forwardedBySupervisor != null || row.forwarded_by_supervisor != null
  ));
}

// Finance and Petty Cash status values are kept separate from the
// procurement-side statuses so a Finance rejection can never erase a Petty
// Cash execution result (and vice versa).
export const PAYMENT_STATUS = {
  PENDING_FINANCE_REVIEW: 'Pending Finance Review',
  RETURNED_FOR_CLARIFICATION: 'Returned for Clarification',
  FINANCE_APPROVED: 'Finance Approved',
  FINANCE_REJECTED: 'Finance Rejected',
  SENT_TO_PETTY_CASH: 'Sent to Petty Cash',
  PENDING_PETTY_CASH_ACCEPTANCE: 'Pending Petty Cash Acceptance',
  PETTY_CASH_ACCEPTED: 'Petty Cash Accepted',
  PAYMENT_IN_PROGRESS: 'Payment in Progress',
  PARTIALLY_PAID: 'Partially Paid',
  PAYMENT_COMPLETED: 'Payment Completed',
  PETTY_CASH_REJECTED: 'Petty Cash Rejected',
  CANCELLED: 'Cancelled'
};

export const PAYMENT_STATUS_LABELS = {
  [PAYMENT_STATUS.PENDING_FINANCE_REVIEW]: 'Pending Finance Review',
  [PAYMENT_STATUS.RETURNED_FOR_CLARIFICATION]: 'Returned for Clarification',
  [PAYMENT_STATUS.FINANCE_APPROVED]: 'Finance Approved',
  [PAYMENT_STATUS.FINANCE_REJECTED]: 'Finance Rejected',
  [PAYMENT_STATUS.SENT_TO_PETTY_CASH]: 'Sent to Petty Cash',
  [PAYMENT_STATUS.PENDING_PETTY_CASH_ACCEPTANCE]: 'Pending Petty Cash Acceptance',
  [PAYMENT_STATUS.PETTY_CASH_ACCEPTED]: 'Petty Cash Accepted',
  [PAYMENT_STATUS.PAYMENT_IN_PROGRESS]: 'Payment in Progress',
  [PAYMENT_STATUS.PARTIALLY_PAID]: 'Partially Paid',
  [PAYMENT_STATUS.PAYMENT_COMPLETED]: 'Payment Completed',
  [PAYMENT_STATUS.PETTY_CASH_REJECTED]: 'Petty Cash Rejected',
  [PAYMENT_STATUS.CANCELLED]: 'Cancelled'
};

export function paymentStatusLabel(status) {
  return PAYMENT_STATUS_LABELS[status] || STATUS_LABELS[status] || status || 'Pending Finance Review';
}

export const INSTRUCTION_STATUS = {
  PENDING: 'Pending',
  ACCEPTED: 'Accepted',
  REJECTED: 'Rejected',
  CLARIFICATION_REQUESTED: 'Clarification Requested',
  IN_PROGRESS: 'In Progress',
  PARTIALLY_PAID: 'Partially Paid',
  COMPLETED: 'Completed',
  CANCELLED: 'Cancelled'
};

export const PETTY_CASH_READY_STATUSES = [
  PAYMENT_STATUS.SENT_TO_PETTY_CASH,
  PAYMENT_STATUS.PENDING_PETTY_CASH_ACCEPTANCE,
  PAYMENT_STATUS.PETTY_CASH_ACCEPTED,
  PAYMENT_STATUS.PAYMENT_IN_PROGRESS,
  PAYMENT_STATUS.PARTIALLY_PAID,
  PAYMENT_STATUS.PAYMENT_COMPLETED,
  PAYMENT_STATUS.PETTY_CASH_REJECTED
];
