import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const page = readFileSync(
  new URL('../src/components/portals/StockKeeperBinCards.jsx', import.meta.url),
  'utf8'
);

test('Bin Card list shows Date, Item, UOM and Quantity columns', () => {
  assert.match(page, /import \{ dateLabel, dateTimeLabel \} from '\.\.\/\.\.\/utils\/format\.js'/);
  assert.match(page, /\['Date', 'Item', 'UOM', 'Quantity', 'Category', 'Location', 'Minimum Level', 'Status'\]/);
  assert.match(page, /\{dateLabel\(item\.updatedAt\)\}/);
  assert.match(page, /<td className="px-4 py-3">\{item\.unit\}<\/td>/);
  assert.match(page, /<td className="px-4 py-3 font-extrabold">\{item\.balance\}<\/td>/);
});

test('Bin Card transaction ledger shows Date, Item, UOM and Quantity columns', () => {
  assert.match(page, /\['Date', 'Item', 'UOM', 'Quantity', 'Reference No\./);
  assert.match(page, /\{dateTimeLabel\(movement\.movementAt\)\}/);
  assert.match(page, /<div className="font-bold">\{item\.name\}<\/div>/);
  assert.match(page, /movement\.direction === 'In' \? '\+' : '-'/);
});

test('Bin Card Stock In buttons have no page heading above them', () => {
  assert.doesNotMatch(page, /<PageHeader/);
  assert.doesNotMatch(page, /Inventory ledger/);
  assert.doesNotMatch(page, /Stock ledger/);
  assert.doesNotMatch(page, /Review item balances and append stock-in/);
  for (const label of ['Stock In', 'Stock Out', 'Adjust']) {
    assert.match(page, new RegExp(`>${label}<`), `${label} button must remain`);
  }
});

test('opening an item shows only its Bin Card details', () => {
  const start = page.indexOf('function BinCardDetails');
  const end = page.indexOf('export default function StockKeeperBinCards');
  assert.ok(start > -1 && end > start);
  const detail = page.slice(start, end);
  assert.doesNotMatch(detail, /<ReportToolbar/);
  assert.doesNotMatch(detail, /\{actions\}/);
  assert.match(detail, /Opening Balance/);
  assert.match(detail, /Bin Card Transactions/);
});
