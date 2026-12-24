import { test } from 'node:test';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import { readSpreadsheetPreview, SPREADSHEET_PREVIEW_MAX_ROWS } from '../src/utils/spreadsheet-preview.js';

test('spreadsheet preview reads worksheet names, values, formulas and columns', async () => {
  const workbook = new ExcelJS.Workbook();
  const worksheet = workbook.addWorksheet('Payments');
  worksheet.addRow(['Reference', 'Amount']);
  worksheet.addRow(['PO-001', 125]);
  worksheet.getCell('C2').value = { formula: 'B2*2', result: 250 };
  const buffer = await workbook.xlsx.writeBuffer();

  const sheets = await readSpreadsheetPreview(buffer);
  assert.equal(sheets.length, 1);
  assert.equal(sheets[0].name, 'Payments');
  assert.deepEqual(sheets[0].columns, ['A', 'B', 'C']);
  assert.deepEqual(sheets[0].rows.map((row) => row.values), [
    ['Reference', 'Amount', ''],
    ['PO-001', '125', '250']
  ]);
  assert.equal(sheets[0].truncated, false);
});

test('spreadsheet preview reports when its row limit truncates a worksheet', async () => {
  const workbook = new ExcelJS.Workbook();
  const worksheet = workbook.addWorksheet('Long list');
  for (let row = 1; row <= SPREADSHEET_PREVIEW_MAX_ROWS + 1; row += 1) {
    worksheet.addRow([row]);
  }
  const buffer = await workbook.xlsx.writeBuffer();

  const [sheet] = await readSpreadsheetPreview(buffer);
  assert.equal(sheet.rows.length, SPREADSHEET_PREVIEW_MAX_ROWS);
  assert.equal(sheet.truncated, true);
});
