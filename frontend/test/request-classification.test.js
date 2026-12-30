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

test('a Service request keeps its items table optional behind a fold-away toggle', () => {
  const form = source('../src/components/portals/CreatePurchaseRequest.jsx');
  const portal = source('../../backend/src/routes/portal.js');
  assert.match(form, /const itemsOptional = isService;/);
  assert.match(form, /<ChevronUp size=\{14\} \/>Hide items/);
  assert.match(form, /<ChevronDown size=\{14\} \/>Add items/);
  assert.match(form, /if \(!activeItems\.length && !itemsOptional\) return 'Add at least one item\.';/);
  assert.match(form, /items: activeItems\.filter/);
  // The backend accepts an empty item list only for Service requests.
  assert.match(portal, /parseItems\(req\.body\.items, \{ allowEmpty: requestType === 'SERVICE' \}\)/);
  assert.match(portal, /if \(!items\.length && normalizeRequestType\(requisition\.requestType\) !== 'SERVICE'\)/);
});

test('emergency item fields appear only for Goods and omit per-item remarks', () => {
  const workspace = source('../src/components/portals/PaymentWorkspace.jsx');
  const itemsStart = workspace.indexOf("{emergencyForm.requestType === 'GOODS' && <section");
  const approverStart = workspace.indexOf('>Approver &amp; payment</p>', itemsStart);
  assert.ok(itemsStart >= 0);
  assert.ok(approverStart > itemsStart);
  assert.doesNotMatch(workspace.slice(itemsStart, approverStart), /Remarks|item\.remarks/);
  assert.match(workspace, /const activeItems = isServiceRequest \? \[\] :/);
  assert.match(workspace, /items: activeItems\.map/);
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

test('HOD request details hide routing and revision metadata and label the item number column', () => {
  const workspace = source('../src/components/portals/PaymentWorkspace.jsx');
  const detailFieldsStart = workspace.indexOf("...(detailKind === 'hod-requisition' ? [");
  const detailFieldsEnd = workspace.indexOf('] : [])', detailFieldsStart);
  assert.ok(detailFieldsStart >= 0);
  assert.ok(detailFieldsEnd > detailFieldsStart);
  const detailFields = workspace.slice(detailFieldsStart, detailFieldsEnd);
  assert.match(detailFields, /Request Type/);
  assert.doesNotMatch(detailFields, /Recommended destination|Revision|Last revised/);
  assert.match(workspace, /\['No', 'Item', 'Description', 'Quantity', 'Unit'\]/);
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
