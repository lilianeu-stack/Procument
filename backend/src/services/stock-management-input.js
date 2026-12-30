import { businessDate } from '../utils/dates.js';

function positiveId(value) {
  const id = Number(value);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

function boundedText(value, maxLength) {
  return typeof value === 'string' ? value.trim().slice(0, maxLength) : '';
}

function transactionDate(value, label) {
  try {
    return { date: businessDate(value, label, { required: true }) };
  } catch (error) {
    return { error: error.message };
  }
}

export function parseSubStockStockInInput(body = {}) {
  const dateResult = transactionDate(body.date, 'Stock-in date');
  if (dateResult.error) return dateResult;
  const input = {
    itemId: positiveId(body.itemId),
    quantity: Number(body.quantity),
    source: boundedText(body.source, 180),
    comments: boundedText(body.comments, 2000),
    idempotencyKey: boundedText(body.idempotencyKey, 80),
    date: dateResult.date
  };
  if (!input.itemId || !Number.isSafeInteger(input.quantity) || input.quantity < 1
    || !input.source || input.idempotencyKey.length < 16) {
    return { error: 'Choose an item, positive quantity, source, transaction date, and valid idempotency key.' };
  }
  return { input };
}

export function parseSubStockStockOutInput(body = {}) {
  const dateResult = transactionDate(body.date, 'Stock-out date');
  if (dateResult.error) return dateResult;
  const input = {
    itemId: positiveId(body.itemId),
    requestItemId: positiveId(body.requestItemId),
    quantity: Number(body.quantity),
    receivedBy: boundedText(body.receivedBy, 150),
    comments: boundedText(body.comments, 2000),
    idempotencyKey: boundedText(body.idempotencyKey, 80),
    date: dateResult.date
  };
  if (!input.itemId || !input.requestItemId || !Number.isSafeInteger(input.quantity) || input.quantity < 1
    || !input.receivedBy || input.idempotencyKey.length < 16) {
    return { error: 'Choose an accepted request item, positive quantity, recipient, transaction date, and valid idempotency key.' };
  }
  return { input };
}

export function parseSubStockInput(body = {}, existing = null) {
  const raw = {
    name: body.name === undefined ? existing?.name : body.name,
    code: body.code === undefined ? existing?.code : body.code,
    departmentId: body.departmentId === undefined ? existing?.departmentId : body.departmentId,
    subDepartmentId: body.subDepartmentId === undefined
      ? existing?.subDepartmentId : body.subDepartmentId,
    description: body.description === undefined ? existing?.description : body.description,
    status: body.status === undefined ? existing?.status : body.status,
    supervisorId: body.supervisorId === undefined ? existing?.supervisorId : body.supervisorId,
    stockKeeperId: body.stockKeeperId === undefined ? existing?.stockKeeperId : body.stockKeeperId
  };
  if ([raw.name, raw.code, raw.description].some((value) =>
    value !== undefined && value !== null && typeof value !== 'string')) {
    return { error: 'Sub-Stock text fields must be valid text.' };
  }
  const input = {
    name: String(raw.name || '').trim(),
    code: String(raw.code || '').trim().toUpperCase(),
    departmentId: positiveId(raw.departmentId),
    subDepartmentId: positiveId(raw.subDepartmentId),
    description: String(raw.description || '').trim(),
    status: raw.status === undefined || raw.status === null ? 'Active' : raw.status,
    supervisorId: raw.supervisorId === null || raw.supervisorId === '' ? null : positiveId(raw.supervisorId),
    stockKeeperId: raw.stockKeeperId === null || raw.stockKeeperId === '' ? null : positiveId(raw.stockKeeperId)
  };
  if (!input.name || input.name.length > 150) {
    return { error: 'Enter a Sub-Stock name of 1 to 150 characters.' };
  }
  if (!/^[A-Z0-9][A-Z0-9_-]{1,39}$/.test(input.code)) {
    return { error: 'Enter a unique Sub-Stock code using 2 to 40 letters, numbers, hyphens, or underscores.' };
  }
  if (!input.subDepartmentId) return { error: 'Choose an existing Sub-Department.' };
  if (!input.departmentId) return { error: 'Choose an existing Parent Department.' };
  if (input.description.length > 4000) return { error: 'Description must be 4,000 characters or fewer.' };
  if (!['Active', 'Inactive'].includes(input.status)) {
    return { error: 'Choose Active or Inactive status.' };
  }
  if (raw.supervisorId !== undefined && raw.supervisorId !== null && raw.supervisorId !== ''
    && !input.supervisorId) {
    return { error: 'Choose a valid Supervisor/Reviewer.' };
  }
  if (raw.stockKeeperId !== undefined && raw.stockKeeperId !== null && raw.stockKeeperId !== ''
    && !input.stockKeeperId) {
    return { error: 'Choose a valid Stock Keeper.' };
  }
  return { input };
}
