import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  EDITABLE_REQUEST_STATUSES, HOD_APPROVED_STATUSES, canEditRequisition, isHodApproved
} from '../src/utils/requisitionEdit.js';

function source(path) {
  return readFileSync(new URL(path, import.meta.url), 'utf8');
}

test('the shared edit rules allow submitted HOD-pending and returned requests', () => {
  assert.ok(EDITABLE_REQUEST_STATUSES.includes('Draft'));
  assert.ok(EDITABLE_REQUEST_STATUSES.includes('Pending HOD Review'));
  assert.ok(EDITABLE_REQUEST_STATUSES.includes('Forwarded to Head of Department'));
  assert.ok(EDITABLE_REQUEST_STATUSES.includes('Returned by HOD for Clarification'));
  assert.ok(!EDITABLE_REQUEST_STATUSES.includes('HOD Approved - Sent to Procurement'));

  const user = { id: 7 };
  const editable = { status: 'Pending HOD Review', requesterId: 7 };
  assert.equal(canEditRequisition(editable, user), true);
  assert.equal(canEditRequisition({ ...editable, requesterId: 8 }, user), false);
});

test('approval locks the request permanently', () => {
  assert.ok(HOD_APPROVED_STATUSES.includes('HOD Approved - Sent to Procurement'));
  assert.ok(HOD_APPROVED_STATUSES.includes('HOD Approved - Sent to Finance'));
  const approved = { status: 'Pending HOD Review', requesterId: 7, editLockedAt: '2026-01-01T00:00:00Z' };
  assert.equal(isHodApproved(approved), true);
  assert.equal(canEditRequisition(approved, { id: 7 }), false);
  assert.equal(canEditRequisition({ status: 'HOD Approved - Sent to Finance', requesterId: 7 }, { id: 7 }), false);
});

test('the request form shows a clear locked state and saves revisions with a guard', () => {
  const form = source('../src/components/portals/CreatePurchaseRequest.jsx');
  assert.match(form, /canEditRequisition\(request, user\)/);
  assert.match(form, /isHodApproved\(request\)/);
  assert.match(form, /expectedRevision: revision/);
  assert.match(form, /if \(locked\) return/);
  assert.match(form, /Editing locked/);
  assert.match(form, /feedbackNode/);
  assert.match(form, /setPendingNavigate/);
  assert.match(form, /submittedEdit/);
  assert.match(form, /const hodPending =/);
  assert.match(form, /disabled=\{destinationLocked\}/);
  assert.match(form, /!submittedEdit && <button type="button" disabled=\{Boolean\(busy\)\} onClick=\{\(\) => save\('submit'\)\}/);
});

test('edit entry points exist in requester and supervisor request lists', () => {
  const requester = source('../src/components/portals/RequesterRequests.jsx');
  assert.match(requester, /canEditRequisition\(request, user\)/);
  assert.match(requester, /canEditRequisition\(detail, user\)/);
  assert.match(requester, /Revision \{Number\(request\.revision\)/);

  const supervisor = source('../src/components/portals/SupervisorRequests.jsx');
  assert.match(supervisor, /canEditRequisition\(request, user\)/);
  assert.match(supervisor, /canEditRequisition\(detail, user\)/);
  assert.match(supervisor, /back: PAGE/);
});

test('request details expose revision history, lock status and the correction action', () => {
  const detail = source('../src/components/portals/RequestDetail.jsx');
  assert.match(detail, /action === 'requisition_edited'/);
  assert.match(detail, /Revision history/);
  assert.match(detail, /isHodApproved\(requisition\)/);
  assert.match(detail, /canEditRequisition\(requisition, user\)/);
  assert.match(detail, /formatEditValue\(field\.old\)/);
  assert.match(detail, /formatEditValue\(field\.new\)/);
});

test('HOD decisions send the opened revision and reload on stale-version errors', () => {
  const workspace = source('../src/components/portals/PaymentWorkspace.jsx');
  const decisions = workspace.match(/decideHodRequest\(/g) || [];
  assert.ok(decisions.length >= 3, 'all HOD decision actions must use the revision guard');
  assert.match(workspace, /expectedRevision: detail\.revision/);
  assert.match(workspace, /revised after you opened it/i);
  assert.match(workspace, /openHodRequisition\(detail\.id\)/);
  assert.match(workspace, /Revision you are reviewing/);
});

test('backend enforces ownership, revisions and a permanent approval lock', () => {
  const portal = source('../../backend/src/routes/portal.js');
  assert.match(portal, /Only the requester who created this request may edit it\./);
  assert.match(portal, /can no longer be edited\./);
  assert.match(portal, /Reopen it and try again\./);
  assert.match(portal, /Reopen the latest version before deciding\./);
  assert.match(portal, /WHERE id = \? AND revision = \? AND edit_locked_at IS NULL/);
  assert.match(portal, /edit_locked_at = NOW\(\)/);
  assert.match(portal, /requisition_edited/);
  assert.match(portal, /Purchase request revised/);

  const db = source('../../backend/src/config/db.js');
  assert.match(db, /requisition-edit-lock-v1/);
  assert.match(db, /ADD COLUMN edit_locked_at DATETIME NULL/);
  assert.match(db, /fk_req_last_edited_by/);

  const schema = source('../../backend/database/schema.sql');
  assert.match(schema, /revision INT UNSIGNED NOT NULL DEFAULT 0/);
  assert.match(schema, /edit_locked_at DATETIME NULL/);
});
