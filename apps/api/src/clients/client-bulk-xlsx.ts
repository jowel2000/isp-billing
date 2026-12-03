import { BadRequestException } from '@nestjs/common';
import ExcelJS from 'exceljs';

/** Area templates and their default monthly bill, in Taka (not paisa). */
export const MONTHLY_BILL_DEFAULTS = {
  BHABANIPUR: 650,
  MOCHAGORA: 500,
} as const;

export type MonthlyBillArea = keyof typeof MONTHLY_BILL_DEFAULTS;

export const MONTHLY_BILL_HEADERS = [
  'Username',
  'Reference ID',
  'Mobile Number',
  'Address',
  'Monthly Bill',
] as const;

const MAX_IMPORT_ROWS = 5000;
const MAX_MONTHLY_BILL_TAKA = 1_000_000;

type FieldKey = 'username' | 'referenceId' | 'mobileNumber' | 'address' | 'monthlyBill';

const HEADER_ALIASES: Record<string, FieldKey> = {
  username: 'username',
  pppoeusername: 'username',
  user: 'username',
  clientusername: 'username',
  referenceid: 'referenceId',
  reference: 'referenceId',
  refid: 'referenceId',
  ref: 'referenceId',
  paymentcode: 'referenceId',
  clientreferenceid: 'referenceId',
  mobilenumber: 'mobileNumber',
  mobile: 'mobileNumber',
  phone: 'mobileNumber',
  phonenumber: 'mobileNumber',
  address: 'address',
  monthlybill: 'monthlyBill',
  monthlybilltaka: 'monthlyBill',
  monthlyamount: 'monthlyBill',
  monthlyfee: 'monthlyBill',
  bill: 'monthlyBill',
};

export interface MonthlyBillExportRow {
  username: string;
  referenceId: string;
  mobileNumber: string;
  address: string;
  monthlyBillTaka: number;
}

export interface ParsedMonthlyBillRow {
  row: number;
  username: string;
  referenceId: string;
  mobileNumber: string;
  address: string;
  monthlyBillTaka: number;
  monthlyAmountPaisa: number;
  errors: string[];
}

export interface ParsedMonthlyBillFile {
  sheetName: string;
  rows: ParsedMonthlyBillRow[];
  validRows: ParsedMonthlyBillRow[];
  errorRows: ParsedMonthlyBillRow[];
}

/** Build the downloadable template. Values written here never touch the DB. */
export async function buildMonthlyBillWorkbook(
  area: MonthlyBillArea,
  rows: MonthlyBillExportRow[],
): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'ISP Billing';
  workbook.created = new Date();

  const sheet = workbook.addWorksheet(area, {
    views: [{ state: 'frozen', ySplit: 1 }],
  });

  sheet.columns = [
    { header: MONTHLY_BILL_HEADERS[0], key: 'username', width: 24 },
    { header: MONTHLY_BILL_HEADERS[1], key: 'referenceId', width: 16 },
    { header: MONTHLY_BILL_HEADERS[2], key: 'mobileNumber', width: 18 },
    { header: MONTHLY_BILL_HEADERS[3], key: 'address', width: 34 },
    { header: MONTHLY_BILL_HEADERS[4], key: 'monthlyBillTaka', width: 16 },
  ];

  const header = sheet.getRow(1);
  header.font = { bold: true, color: { argb: 'FF1E293B' } };
  header.fill = {
    type: 'pattern',
    pattern: 'solid',
    fgColor: { argb: 'FFF1F5F9' },
  };
  header.alignment = { vertical: 'middle' };
  header.height = 22;

  for (const row of rows) {
    sheet.addRow({
      username: row.username,
      referenceId: row.referenceId,
      mobileNumber: row.mobileNumber,
      address: row.address,
      monthlyBillTaka: row.monthlyBillTaka,
    });
  }

  sheet.getColumn(5).numFmt = '#,##0.00';
  sheet.autoFilter = {
    from: { row: 1, column: 1 },
    to: { row: Math.max(1, rows.length + 1), column: 5 },
  };

  const validation: ExcelJS.DataValidation = {
    type: 'decimal',
    operator: 'greaterThan',
    formulae: [0],
    allowBlank: false,
    showErrorMessage: true,
    errorTitle: 'Invalid monthly bill',
    error: 'Monthly Bill must be a positive number.',
  };
  for (let index = 2; index <= rows.length + 1; index += 1) {
    sheet.getCell(index, 5).dataValidation = validation;
  }

  const buffer = await workbook.xlsx.writeBuffer();
  return Buffer.from(buffer as ArrayBuffer);
}

/** Parse an uploaded .xlsx into validated rows. Performs no database writes. */
export async function parseMonthlyBillWorkbook(
  input: Buffer,
): Promise<ParsedMonthlyBillFile> {
  let workbook: ExcelJS.Workbook;
  try {
    workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(input as any);
  } catch {
    throw new BadRequestException('Could not read the Excel file. Upload a valid .xlsx file.');
  }

  const sheet = workbook.worksheets[0];
  if (!sheet) {
    throw new BadRequestException('The Excel file has no worksheet.');
  }
  if (sheet.rowCount > MAX_IMPORT_ROWS + 1) {
    throw new BadRequestException(`Import is limited to ${MAX_IMPORT_ROWS} rows per file.`);
  }

  const headerRow = sheet.getRow(1);
  const columns: Partial<Record<FieldKey, number>> = {};
  headerRow.eachCell((cell, colNumber) => {
    const normalized = normalizeHeader(cellText(cell.value));
    const field = normalized ? HEADER_ALIASES[normalized] : undefined;
    if (field && columns[field] === undefined) columns[field] = colNumber;
  });

  if (
    columns.monthlyBill === undefined ||
    (columns.username === undefined && columns.referenceId === undefined)
  ) {
    throw new BadRequestException(
      'Excel headers must include Monthly Bill and at least one of Reference ID or Username. ' +
        `Expected: ${MONTHLY_BILL_HEADERS.join(', ')}.`,
    );
  }

  const rows: ParsedMonthlyBillRow[] = [];
  for (let index = 2; index <= sheet.rowCount; index += 1) {
    const sheetRow = sheet.getRow(index);
    const value = (field: FieldKey) =>
      columns[field] === undefined ? '' : cellText(sheetRow.getCell(columns[field]!).value);

    const username = value('username');
    const referenceId = value('referenceId');
    const mobileNumber = value('mobileNumber');
    const address = value('address');
    const billRaw = value('monthlyBill');

    if (!username && !referenceId && !mobileNumber && !address && !billRaw) continue;

    const errors: string[] = [];
    if (!referenceId && !username) {
      errors.push('Reference ID or Username is required');
    }

    const bill = parseTaka(billRaw);
    if (bill.error) errors.push(bill.error);

    rows.push({
      row: index,
      username,
      referenceId,
      mobileNumber,
      address,
      monthlyBillTaka: bill.value,
      monthlyAmountPaisa: bill.paisa,
      errors,
    });
  }

  if (rows.length === 0) {
    throw new BadRequestException('The Excel file has no client rows to import.');
  }
  if (rows.some((row) => row.monthlyAmountPaisa > Number.MAX_SAFE_INTEGER)) {
    throw new BadRequestException('Monthly Bill values are too large.');
  }

  return {
    sheetName: sheet.name,
    rows,
    validRows: rows.filter((row) => row.errors.length === 0),
    errorRows: rows.filter((row) => row.errors.length > 0),
  };
}

function normalizeHeader(value: string): string {
  return value.toLowerCase().replace(/[\s_\-.]+/g, '');
}

function cellText(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '';
  if (typeof value === 'boolean') return String(value);
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(cellText).filter(Boolean).join(' ').trim();
  if (typeof value === 'object') {
    const object = value as Record<string, unknown>;
    if ('result' in object) return cellText(object.result);
    if ('richText' in object) return cellText(object.richText);
    if ('text' in object) return cellText(object.text);
  }
  return '';
}

function parseTaka(raw: string): { value: number; paisa: number; error?: string } {
  if (!raw) return { value: 0, paisa: 0, error: 'Monthly Bill is required' };

  const normalized = raw
    .replace(/[\s,৳]/g, '')
    .replace(/^(tk|taka|bdt)/i, '')
    .trim();
  if (!/^\d+(\.\d{1,2})?$/.test(normalized)) {
    return { value: 0, paisa: 0, error: 'Monthly Bill must be a positive number' };
  }

  const value = Number(normalized);
  if (!Number.isFinite(value) || value <= 0 || value > MAX_MONTHLY_BILL_TAKA) {
    return { value: 0, paisa: 0, error: 'Monthly Bill is outside the allowed range' };
  }

  const paisa = Math.round(value * 100);
  if (!Number.isSafeInteger(paisa) || paisa <= 0) {
    return { value: 0, paisa: 0, error: 'Monthly Bill is outside the allowed range' };
  }
  return { value, paisa };
}
