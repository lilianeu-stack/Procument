import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = (relative) => readFileSync(new URL(relative, import.meta.url), 'utf8');

test('the Supervisor request form requires an intentional Goods or Service selection', () => {
  const form = source('../src/components/portals/CreatePurchaseRequest.jsx');
  assert.match(form, /Request Type \*/);
  assert.match(form, /REQUEST_TYPE_OPTIONS\.map/);
  assert.match(form, /useState\(''\)/);
  assert.match(form, /Select Goods or Service as the request type/);
  assert.match(form, /requestType: requestType \|\| undefined/);
  assert.match(form, /Service requests must be sent to the Head of Department/);
});

test('request type labels map to the mandatory approval destinations', () => {
  const util = source('../src/utils/requestType.js');
  assert.match(util, /value: 'GOODS'/);
  assert.match(util, /value: 'SERVICE'/);
  assert.match(util, /if \(type === 'GOODS'\) return 'Procurement'/);
  assert.match(util, /if \(type === 'SERVICE'\) return 'Finance'/);
});

test('the Approver sees the classification and only approves the automatic route', () => {
  const workspace = source('../src/components/portals/PaymentWorkspace.jsx');
  assert.match(workspace, /Request Type/);
  assert.match(workspace, /Recommended Destination/);
  assert.match(workspace, /Approve and send to/);
  assert.doesNotMatch(workspace, /destination: 'Procurement'|destination: 'Finance'/);
});

test('the official request document prints the request type', () => {
  const document = source('../src/components/documents/MaterialRequestDocument.jsx');
  assert.match(document, /requestTypeLabel\(requisition\.requestType\)/);
  assert.match(document, /Request Type:/);
});

test('legacy unclassified returns can be corrected without changing an existing type', () => {
  const detail = source('../src/components/portals/RequestDetail.jsx');
  assert.match(detail, /Request Type \(required correction\)/);
  assert.match(detail, /requestType: correctionRequestType \|\| undefined/);
});
