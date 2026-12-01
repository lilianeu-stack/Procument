import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const page = readFileSync(
  new URL('../src/components/portals/StockKeeperRequesters.jsx', import.meta.url),
  'utf8'
);

test('List of Requesters renders without datacards', () => {
  for (const removed of [
    '<StatCard', 'total Requesters', 'Registered accounts',
    'Accounts enabled', 'Accounts disabled', 'Represented in the directory'
  ]) {
    assert.doesNotMatch(page, new RegExp(removed.replace(/[?*+()]/g, '\\$&')), `${removed} must not appear on the List of Requesters page`);
  }
  assert.match(page, /title="Requester directory"/);
});
