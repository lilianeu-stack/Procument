function positiveId(value) {
  const id = Number(value);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

function quantity(value) {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
}

export function parseGrnStockkeeperDecision(body) {
  const action = String(body?.action || '').trim().toLowerCase();
  const actions = { accept: 'Accept', reject: 'Reject', clarification: 'Clarification' };
  if (!actions[action]) {
    throw Object.assign(new Error('Choose accept, reject, or request clarification.'), { status: 400 });
  }
  const idempotencyKey = String(body?.idempotencyKey || '').trim();
  if (idempotencyKey.length < 16 || idempotencyKey.length > 60) {
    throw Object.assign(new Error('A valid receiving idempotency key is required.'), { status: 400 });
  }
  const comments = String(body?.comments || '').trim().slice(0, 1000);
  if (action !== 'accept' && !comments) {
    throw Object.assign(new Error('Add a reason for rejection or clarification.'), { status: 400 });
  }
  if (!Array.isArray(body?.lines) || !body.lines.length || body.lines.length > 100) {
    throw Object.assign(new Error('Choose at least one GRN item line.'), { status: 400 });
  }

  const lines = [];
  const seen = new Set();
  for (const raw of body.lines) {
    const lineId = positiveId(raw?.lineId);
    if (!lineId || seen.has(lineId)) {
      throw Object.assign(new Error('Each GRN item line must be valid and included only once.'), { status: 400 });
    }
    seen.add(lineId);
    const acceptedQuantity = quantity(raw?.acceptedQuantity ?? 0);
    const rejectedQuantity = quantity(raw?.rejectedQuantity ?? 0);
    if (acceptedQuantity === null || rejectedQuantity === null) {
      throw Object.assign(new Error('Accepted and rejected quantities must be whole numbers.'), { status: 400 });
    }
    if (action === 'accept' && acceptedQuantity + rejectedQuantity < 1) {
      throw Object.assign(new Error('Enter a physically received quantity for each line.'), { status: 400 });
    }
    if (action !== 'accept' && (acceptedQuantity || rejectedQuantity)) {
      throw Object.assign(new Error('Quantities can only be recorded when accepting a GRN line.'), { status: 400 });
    }
    lines.push({
      lineId,
      acceptedQuantity,
      rejectedQuantity,
      comments: String(raw?.comments || '').trim().slice(0, 1000)
    });
  }

  return { action: actions[action], idempotencyKey, comments, lines };
}

export function grnStockkeeperLineStatus(reported, accepted, rejected) {
  return accepted + rejected >= reported ? 'Accepted' : 'Partially accepted';
}
