import ExcelJS from 'exceljs';

export const SPREADSHEET_PREVIEW_MAX_ROWS = 200;
export const SPREADSHEET_PREVIEW_MAX_COLUMNS = 30;

function cellText(value) {
  if (value === null || value === undefined) return '';
  if (value instanceof Date) return value.toLocaleString();
  if (typeof value !== 'object') return String(value);
  if (Array.isArray(value.richText)) return value.richText.map((part) => part.text || '').join('');
  if (value.result !== undefined) return cellText(value.result);
  if (typeof value.text === 'string') return value.text;
  if (typeof value.error === 'string') return value.error;
  if (typeof value.formula === 'string') return `=${value.formula}`;
  if (typeof value.hyperlink === 'string') return value.hyperlink;
  return '';
}

export async function readSpreadsheetPreview(fileData) {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(fileData);

  return workbook.worksheets.map((worksheet) => {
    const columnCount = Math.min(worksheet.columnCount, SPREADSHEET_PREVIEW_MAX_COLUMNS);
    const rows = [];
    const rowLimit = Math.min(worksheet.rowCount, SPREADSHEET_PREVIEW_MAX_ROWS);
    for (let rowNumber = 1; rowNumber <= rowLimit; rowNumber += 1) {
      const row = worksheet.getRow(rowNumber);
      if (!row.hasValues) continue;
      rows.push({
        number: rowNumber,
        values: Array.from({ length: columnCount }, (_, index) => cellText(row.getCell(index + 1).value))
      });
    }

    return {
      name: worksheet.name,
      columns: Array.from({ length: columnCount }, (_, index) => {
        let number = index + 1;
        let label = '';
        while (number) {
          const remainder = (number - 1) % 26;
          label = String.fromCharCode(65 + remainder) + label;
          number = Math.floor((number - 1) / 26);
        }
        return label;
      }),
      rows,
      truncated: worksheet.rowCount > SPREADSHEET_PREVIEW_MAX_ROWS
        || worksheet.columnCount > SPREADSHEET_PREVIEW_MAX_COLUMNS
    };
  });
}
