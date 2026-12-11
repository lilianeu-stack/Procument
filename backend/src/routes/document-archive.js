import { Router } from 'express';
import {
  archiveDocument, archiveDocumentRecord, archiveDocuments, archiveMonths, archiveSelection,
  archiveYears, createDocumentShare, documentShareDetail, listDocumentShares, shareRecipients
} from '../services/document-archive.js';
import { renderRecordPdf } from '../services/exports.js';

const router = Router();

const SHARE_ROLES = new Set(['finance', 'admin']);

function canShare(user) {
  const roles = Array.isArray(user?.roles) && user.roles.length ? user.roles : [user?.role];
  return roles.some((role) => SHARE_ROLES.has(role));
}

function forbidSharing(res) {
  return res.status(403).json({ message: 'Only Finance can share archived documents.' });
}

function safeFileName(value) {
  return String(value || 'document').replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'document';
}

router.get('/documents/archive/years', async (req, res, next) => {
  try {
    return res.json({ years: await archiveYears(req.user) });
  } catch (error) { return next(error); }
});

router.get('/documents/archive/years/:year/months', async (req, res, next) => {
  try {
    const result = await archiveMonths(req.user, req.params.year);
    if (!result) return res.status(400).json({ message: 'Select a valid four-digit archive year.' });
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
    const result = await archiveSelection(req.user, req.params.year);
    if (!result) return res.status(400).json({ message: 'Select a valid four-digit archive year.' });
    return res.json(result);
  } catch (error) { return next(error); }
});

router.get('/documents/archive/years/:year/months/:month/selection', async (req, res, next) => {
  try {
    const result = await archiveSelection(req.user, req.params.year, req.params.month);
    if (!result) return res.status(400).json({ message: 'Select a valid archive year and month.' });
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
    const result = await archiveDocument(req.user, req.params.source, req.params.recordId);
    if (!result) return res.status(404).json({ message: 'Document not found in your archive scope.' });
    return res.json(result);
  } catch (error) { return next(error); }
});

router.get('/documents/archive/documents/:source/:recordId/pdf', async (req, res, next) => {
  try {
    const record = await archiveDocumentRecord(req.user, req.params.source, req.params.recordId);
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

export default router;
