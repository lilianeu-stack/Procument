export const MAX_PO_ATTACHMENT_COUNT = 5;
export const MAX_PO_ATTACHMENT_BYTES = 5 * 1024 * 1024;
export const MAX_PO_ATTACHMENT_TOTAL_BYTES = 7 * 1024 * 1024;

const ALLOWED_MIME_TYPES = new Set([
  'application/pdf',
  'text/plain',
  'text/csv',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'image/png',
  'image/jpeg',
  'image/webp'
]);

function badRequest(message) {
  const error = new Error(message);
  error.status = 400;
  return error;
}

export function parsePurchaseOrderAttachments(value) {
  if (value == null) return [];
  if (!Array.isArray(value) || value.length > MAX_PO_ATTACHMENT_COUNT) {
    throw badRequest(`Attach no more than ${MAX_PO_ATTACHMENT_COUNT} supporting documents.`);
  }

  let totalBytes = 0;
  const attachments = value.map((attachment) => {
    const fileName = String(attachment?.fileName || '').trim().replace(/[\\/\r\n]/g, '_').slice(0, 255);
    const mimeType = String(attachment?.mimeType || '').trim();
    const encoded = String(attachment?.data || '').replace(/^data:[^;]+;base64,/, '');
    if (!fileName || !ALLOWED_MIME_TYPES.has(mimeType)
      || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encoded)) {
      throw badRequest('The supporting document type or contents are invalid.');
    }

    const fileData = Buffer.from(encoded, 'base64');
    if (!fileData.length || fileData.length > MAX_PO_ATTACHMENT_BYTES) {
      throw badRequest('Each supporting document must be smaller than 5 MB.');
    }
    totalBytes += fileData.length;
    if (totalBytes > MAX_PO_ATTACHMENT_TOTAL_BYTES) {
      throw badRequest('Supporting documents must total no more than 7 MB.');
    }
    return { fileName, mimeType, fileData };
  });
  return attachments;
}
