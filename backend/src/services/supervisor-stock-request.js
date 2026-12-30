function positiveId(value) {
  const id = Number(value);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

function boundedText(value, maxLength) {
  return typeof value === 'string' ? value.trim().slice(0, maxLength) : '';
}

export function parseSupervisorStockRequest(body = {}) {
  const input = {
    itemId: positiveId(body.itemId),
    quantity: Number(body.quantity),
    purpose: boundedText(body.purpose, 2000),
    destination: boundedText(body.destination, 255),
    comments: boundedText(body.comments, 2000),
    idempotencyKey: boundedText(body.idempotencyKey, 80)
  };
  if (!input.itemId || !Number.isSafeInteger(input.quantity) || input.quantity < 1) {
    return { error: 'Choose an item and enter a positive whole-number quantity.' };
  }
  if (!input.purpose) return { error: 'Enter the purpose for requesting this item.' };
  if (!input.destination) return { error: 'Enter the intended destination or department location.' };
  if (input.idempotencyKey.length < 16) {
    return { error: 'A request idempotency key is required. Refresh and retry the form.' };
  }
  return { input };
}

export function supervisorStockRequestStatus(row) {
  const requested = Number(row.requestedQuantity) || 0;
  const accepted = Number(row.acceptedQuantity) || 0;
  const issued = Number(row.issuedQuantity) || 0;
  if (row.stockkeeperDecision === 'Rejected' || row.requestStatus === 'Rejected') return 'Rejected';
  if (row.stockkeeperDecision === 'Clarification') return 'Returned for Clarification';
  if (accepted > 0 && issued >= accepted && accepted < requested) return 'Partially Fulfilled';
  if (row.requestStatus === 'Issued' || (accepted > 0 && issued >= accepted)) return 'Completed';
  if (issued > 0) return 'Partially Fulfilled';
  if (row.stockkeeperDecision === 'Accepted') return accepted < requested ? 'Partially Accepted' : 'Accepted';
  if (row.requestStatus === 'Approved') return 'Sent to Stock Keeper';
  return 'Pending Review';
}
