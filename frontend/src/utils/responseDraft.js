const DRAFT_PREFIX = 'request-response-draft:';

export function responseDraftKey(token) {
  return `${DRAFT_PREFIX}${token || 'missing'}`;
}

// Public response links can be opened on unstable mobile connections. Keep the
// typed answer in the browser session so a reload never loses what was written.
export function readResponseDraft(token) {
  try {
    const raw = globalThis.sessionStorage?.getItem(responseDraftKey(token));
    const value = raw ? JSON.parse(raw) : null;
    return {
      responderName: typeof value?.responderName === 'string' ? value.responderName : '',
      comment: typeof value?.comment === 'string' ? value.comment : ''
    };
  } catch {
    return { responderName: '', comment: '' };
  }
}

export function saveResponseDraft(token, draft) {
  try {
    globalThis.sessionStorage?.setItem(responseDraftKey(token), JSON.stringify({
      responderName: String(draft?.responderName || ''),
      comment: String(draft?.comment || '')
    }));
  } catch {
    // Storage can be unavailable in private browsing; the form still works.
  }
}

export function clearResponseDraft(token) {
  try {
    globalThis.sessionStorage?.removeItem(responseDraftKey(token));
  } catch {
    // Nothing to clear when storage is unavailable.
  }
}
