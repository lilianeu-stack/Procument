import { Router } from 'express';
import {
  archiveDays, archiveDepartments, archiveDestinations, archiveDocument, archiveDocumentRecord, archiveDocuments, archiveMonths, archiveSelection,
  archiveYears, archivedDocumentAttachment, createArchiveYear, createArchivedDocument, createDocumentShare,
  deleteArchiveYear, documentShareDetail, listDocumentShares, searchLinkableDocuments, shareRecipients
} from '../services/document-archive.js';
import { procurementReview } from '../services/procurement-review.js';
import { renderProcurementReviewPdf, renderRecordPdf, renderRecordXlsx } from '../services/exports.js';

const router = Router();

const SHARE_ROLES = new Set(['finance', 'admin']);

function canShare(user) {
  const roles = Array.isArray(user?.roles) && user.roles.length ? user.roles : [user?.role];
  return roles.some((role) => SHARE_ROLES.has(role));
}

function forbidSharing(res) {
  return res.status(403).json({ message: 'Only Finance can share archived documents.' });
}

function isAdmin(user) {
  const roles = Array.isArray(user?.roles) && user.roles.length ? user.roles : [user?.role];
  return roles.includes('admin');
}

function forbidYearManagement(res) {
  return res.status(403).json({ message: 'Only an authorized Administrator can create or delete archive years.' });
}

function safeFileName(value) {
  return String(value || 'document').replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'document';
}

router.get('/documents/archive/years', async (req, res, next) => {
  try {
    const years = await archiveYears(req.user, req.query.departmentId);
    if (!years) return res.status(400).json({ message: 'Select a valid archive department.' });
    return res.json({ years });
  } catch (error) { return next(error); }
});

router.get('/documents/archive/departments', async (req, res, next) => {
  try {
    return res.json({ departments: await archiveDepartments(req.user) });
  } catch (error) { return next(error); }
});

router.post('/documents/archive/years', async (req, res, next) => {
  try {
    if (!isAdmin(req.user)) return forbidYearManagement(res);
    return res.status(201).json(await createArchiveYear(req.user, req.body?.year));
  } catch (error) { return next(error); }
});

router.delete('/documents/archive/years/:year', async (req, res, next) => {
  try {
    if (!isAdmin(req.user)) return forbidYearManagement(res);
    return res.json(await deleteArchiveYear(req.user, req.params.year));
  } catch (error) { return next(error); }
});

router.get('/documents/archive/years/:year/months', async (req, res, next) => {
  try {
    const result = await archiveMonths(req.user, req.params.year, req.query.departmentId);
    if (!result) return res.status(400).json({ message: 'Select a valid four-digit archive year.' });
    return res.json(result);
  } catch (error) { return next(error); }
});

router.get('/documents/archive/years/:year/months/:month/days', async (req, res, next) => {
  try {
    const result = await archiveDays(req.user, req.params.year, req.params.month, req.query.departmentId);
    if (!result) return res.status(400).json({ message: 'Select a valid archive year and month.' });
    return res.json(result);
  } catch (error) { return next(error); }
});

router.get('/documents/archive/years/:year/months/:month/days/:day/destinations', async (req, res, next) => {
  try {
    const result = await archiveDestinations(req.user, req.params.year, req.params.month,
      req.params.day, req.query.departmentId);
    if (!result) return res.status(400).json({ message: 'Select a valid archive date and department.' });
    return res.json(result);
  } catch (error) { return next(error); }
});

router.get('/documents/archive/years/:year/months/:month/days/:day/documents', async (req, res, next) => {
  try {
    const result = await archiveDocuments(req.user, req.params.year, req.params.month,
      { ...req.query, day: req.params.day });
    if (!result) return res.status(400).json({ message: 'Select a valid archive year, month and day.' });
    return res.json(result);
  } catch (error) { return next(error); }
});

router.get('/documents/archive/years/:year/months/:month/documents', async (req, res, next) => {
  try {
    const result = await archiveDocuments(req.user, req.params.year, req.params.month, req.query);
    if (!result) return res.status(400).json({ message: 'Select a valid archive year and month.' });
    return res.json(result);
  } catch (error) { return next(error); }
});

router.get('/documents/archive/years/:year/selection', async (req, res, next) => {
  try {
    const result = await archiveSelection(req.user, req.params.year, null, null, req.query.departmentId);
    if (!result) return res.status(400).json({ message: 'Select a valid four-digit archive year.' });
    return res.json(result);
  } catch (error) { return next(error); }
});

router.get('/documents/archive/years/:year/months/:month/selection', async (req, res, next) => {
  try {
    const result = await archiveSelection(req.user, req.params.year, req.params.month, null, req.query.departmentId);
    if (!result) return res.status(400).json({ message: 'Select a valid archive year and month.' });
    return res.json(result);
  } catch (error) { return next(error); }
});

router.get('/documents/archive/years/:year/months/:month/days/:day/selection', async (req, res, next) => {
  try {
    const result = await archiveSelection(req.user, req.params.year, req.params.month, req.params.day,
      req.query.departmentId, req.query.destination);
    if (!result) return res.status(400).json({ message: 'Select a valid archive date and destination.' });
    return res.json(result);
  } catch (error) { return next(error); }
});

router.get('/documents/archive/share/recipients', async (req, res, next) => {
  try {
    if (!canShare(req.user)) return forbidSharing(res);
    return res.json({ recipients: await shareRecipients(req.user) });
  } catch (error) { return next(error); }
});

router.get('/documents/archive/shares', async (req, res, next) => {
  try {
    const box = req.query.box === 'sent' ? 'sent' : 'received';
    if (box === 'sent' && !canShare(req.user)) return forbidSharing(res);
    return res.json({ box, shares: await listDocumentShares(req.user, box) });
  } catch (error) { return next(error); }
});

router.get('/documents/archive/shares/:shareId', async (req, res, next) => {
  try {
    const result = await documentShareDetail(req.user, req.params.shareId);
    if (!result) return res.status(404).json({ message: 'Shared document record not found.' });
    return res.json(result);
  } catch (error) { return next(error); }
});

router.post('/documents/archive/shares', async (req, res, next) => {
  try {
    if (!canShare(req.user)) return forbidSharing(res);
    const result = await createDocumentShare(req.user, req.body || {});
    return res.status(201).json(result);
  } catch (error) { return next(error); }
});

router.get('/documents/archive/documents/:source/:recordId', async (req, res, next) => {
  try {
    const result = await archiveDocument(req.user, req.params.source, req.params.recordId, req.query.departmentId);
    if (!result) return res.status(404).json({ message: 'Document not found in your archive scope.' });
    return res.json(result);
  } catch (error) { return next(error); }
});

router.get('/documents/archive/documents/:source/:recordId/review', async (req, res, next) => {
  try {
    const result = await procurementReview(req.user, req.params.source, req.params.recordId, req.query.departmentId);
    if (!result) return res.status(404).json({ message: 'Document not found in your archive scope.' });
    return res.json(result);
  } catch (error) { return next(error); }
});

router.get('/documents/archive/documents/:source/:recordId/review/pdf', async (req, res, next) => {
  try {
    const result = await procurementReview(req.user, req.params.source, req.params.recordId, req.query.departmentId);
    if (!result) return res.status(404).json({ message: 'Document not found in your archive scope.' });
    const pdf = await renderProcurementReviewPdf(result.review);
    const fileName = `${safeFileName(`Procurement-review-${result.review?.root?.requestReference || result.document?.reference || 'document'}`)}.pdf`;
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Length', pdf.length);
    res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    return res.send(pdf);
  } catch (error) { return next(error); }
});

router.get('/documents/archive/linkable', async (req, res, next) => {
  try {
    const records = await searchLinkableDocuments(req.user, req.query.sourceKeys,
      req.query.search, req.query.limit);
    return res.json({ records });
  } catch (error) { return next(error); }
});

router.post('/documents/archive/entries', async (req, res, next) => {
  try {
    const result = await createArchivedDocument(req.user, req.body || {});
    return res.status(201).json(result);
  } catch (error) { return next(error); }
});

router.get('/documents/archive/archived-documents/:documentId/attachments/:attachmentId', async (req, res, next) => {
  try {
    const attachment = await archivedDocumentAttachment(
      req.user, req.params.documentId, req.params.attachmentId, req.query.inline === '1', req.query.departmentId
    );
    if (!attachment) return res.status(404).json({ message: 'Archive attachment not found.' });
    const fileData = Buffer.from(attachment.fileData || []);
    if (!fileData.length || fileData.length !== Number(attachment.fileSize)) {
      return res.status(410).json({ message: 'This attachment is empty or incomplete.' });
    }
    const fileName = String(attachment.fileName || 'archive-attachment').replace(/["\\\r\n]/g, '_');
    res.setHeader('Content-Type', attachment.mimeType || 'application/octet-stream');
    res.setHeader('Content-Length', fileData.length);
    res.setHeader('Content-Disposition', `${attachment.inline ? 'inline' : 'attachment'}; filename="${fileName}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    return res.send(fileData);
  } catch (error) { return next(error); }
});

router.get('/documents/archive/documents/:source/:recordId/pdf', async (req, res, next) => {
  try {
    const record = await archiveDocumentRecord(req.user, req.params.source, req.params.recordId, req.query.departmentId);
    if (!record) return res.status(404).json({ message: 'Document not found in your archive scope.' });
    const pdf = await renderRecordPdf(record);
    const fileName = `${safeFileName(record.reference || record.label)}.pdf`;
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Length', pdf.length);
    res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    return res.send(pdf);
  } catch (error) { return next(error); }
});

router.get('/documents/archive/documents/:source/:recordId/xlsx', async (req, res, next) => {
  try {
    const record = await archiveDocumentRecord(req.user, req.params.source, req.params.recordId, req.query.departmentId);
    if (!record) return res.status(404).json({ message: 'Document not found in your archive scope.' });
    const workbook = await renderRecordXlsx(record);
    const fileName = `${safeFileName(record.reference || record.label)}.xlsx`;
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Length', workbook.length);
    res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    return res.send(workbook);
  } catch (error) { return next(error); }
});

export default router;
