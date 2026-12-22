import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canAccessPage, defaultPageForPortal, PORTALS } from '../src/utils/access.js';
import { buildRoute, parseRoute, readRouteFromLocation } from '../src/utils/routes.js';

test('supplier quotation links parse as their own public portal', () => {
  const route = parseRoute('#/supplier/RFQ?token=v1.payload.signature');
  assert.equal(route.portal, PORTALS.SUPPLIER);
  assert.equal(route.page, 'RFQ');
  assert.equal(route.query.token, 'v1.payload.signature');
  assert.equal(defaultPageForPortal(PORTALS.SUPPLIER), 'RFQ');
  assert.equal(canAccessPage('supplier', 'RFQ'), true);
  assert.equal(canAccessPage('requestor', 'RFQ'), false);
});

test('one shared supplier RFQ link routes directly to the RFQ quotation form', () => {
  const route = readRouteFromLocation({
    pathname: '/supplier/rfq/shared/s1.payload.signature',
    search: '',
    hash: ''
  });
  assert.equal(route.portal, PORTALS.SUPPLIER);
  assert.equal(route.page, 'RFQShared');
  assert.equal(route.query.token, 's1.payload.signature');
});

test('supplier links survive route building with a signed token', () => {
  const hash = buildRoute('supplier', 'RFQ', { token: 'v1.a.b-c_d' });
  assert.equal(hash, '#/supplier/RFQ?token=v1.a.b-c_d');
  assert.equal(parseRoute(hash).query.token, 'v1.a.b-c_d');
});

test('HashRouter supplier links read the token from the hash query without staff authentication', () => {
  const route = readRouteFromLocation({
    pathname: '/',
    search: '?token=wrong-location-query',
    hash: '#/supplier/RFQ?token=mail-token-value'
  });

  assert.equal(route.portal, PORTALS.SUPPLIER);
  assert.equal(route.page, 'RFQ');
  assert.equal(route.query.token, 'mail-token-value');
});

test('purchase order pricing links parse as their own public portal', () => {
  const route = parseRoute('#/supplier-pricing/quote?token=v1.payload.signature');
  assert.equal(route.portal, PORTALS.SUPPLIER_PRICING);
  assert.equal(route.page, 'quote');
  assert.equal(route.query.token, 'v1.payload.signature');
  assert.equal(defaultPageForPortal(PORTALS.SUPPLIER_PRICING), 'Quote');
  assert.equal(canAccessPage('supplier-pricing', 'Quote'), true);
  assert.equal(canAccessPage('supplier-pricing', 'quote'), true);
});

test('purchase order pricing links are restricted to the token portal', () => {
  for (const role of ['admin', 'procurement', 'supplier', 'approver', 'requestor', 'storekeeper', 'supervisor']) {
    assert.equal(canAccessPage(role, 'Quote'), false, `${role} must not access the supplier pricing page`);
  }
  assert.equal(canAccessPage('supplier-pricing', 'RFQ'), false);
});

test('purchase order pricing links survive route building with a signed token', () => {
  const hash = buildRoute('supplier-pricing', 'Quote', { token: 'v1.a.b-c_d' });
  assert.equal(hash, '#/supplier-pricing/Quote?token=v1.a.b-c_d');
  assert.equal(parseRoute(hash).portal, PORTALS.SUPPLIER_PRICING);
  assert.equal(parseRoute(hash).query.token, 'v1.a.b-c_d');
  assert.equal(parseRoute('#/supplier-pricing/quote?token=abc').query.token, 'abc');
});
