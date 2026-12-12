import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (relative) => readFileSync(new URL(relative, import.meta.url), 'utf8');

test('requisitions persist a controlled Goods/Service classification', () => {
  const schema = read('../database/schema.sql');
  const database = read('../src/config/db.js');
  assert.match(schema, /request_type ENUM\('GOODS','SERVICE'\) NULL/);
  assert.match(database, /ADD COLUMN request_type ENUM\('GOODS','SERVICE'\)/);
});

test('the backend derives the Approver destination from the saved classification', () => {
  const portal = read('../src/routes/portal.js');
  const start = portal.indexOf("router.post('/hod/requisitions/:id/decision'");
  const end = portal.indexOf('router.', start + 10);
  const hodDecision = portal.slice(start, end);
  assert.ok(start >= 0, 'the HOD decision route must exist');
  assert.match(portal, /function normalizeRequestType/);
  assert.match(portal, /function destinationForRequestType/);
  assert.match(portal, /r\.request_type AS requestType/);
  assert.match(hodDecision, /const requestType = normalizeRequestType\(requisition\.requestType\)/);
  assert.match(hodDecision, /const destination = destinationForRequestType\(requestType\)/);
  assert.doesNotMatch(hodDecision, /const destination = text\(req\.body\.destination/);
  assert.match(portal, /Service requests must be sent to the Head of Department/);
});

test('submission requires the classification and preserves it through rejection or return', () => {
  const portal = read('../src/routes/portal.js');
  assert.match(portal, /Select Goods or Service as the request type before submitting/);
  assert.match(portal, /requestType, reason: reason \|\| null/);
  assert.match(portal, /decision, reason, requestType: normalizeRequestType\(requisition\.requestType\)/);
  assert.match(portal, /The Goods\/Service request type is locked after submission/);
});
