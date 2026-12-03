import * as CFB from "cfb";
import ExcelJS from "exceljs";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { fixture } from "./fixture-copy";

/**
 * Synthetic ledger reports in the accounting system's export layout (Excel 5.0 .xls, one sheet), so tests never
 * need the client's real ledger. The layout copies the real October 2026 reports cell for cell: same columns,
 * same header rows, same subtotal and total rows (including the totals that sit one column to the left).
 */
export type Cells = Record<string, string | number>; // "A1" -> value

const col = (ref: string) => ref.match(/^[A-Z]+/)![0].charCodeAt(0) - 65;
const row = (ref: string) => Number(ref.match(/\d+$/)![0]) - 1;

function record(type: number, body: Buffer): Buffer {
  const head = Buffer.alloc(4);
  head.writeUInt16LE(type, 0);
  head.writeUInt16LE(body.length, 2);
  return Buffer.concat([head, body]);
}

function bof(substream: number, version = 0x0500): Buffer {
  const b = Buffer.alloc(8);
  b.writeUInt16LE(version, 0);
  b.writeUInt16LE(substream, 2);
  return record(0x0809, b);
}

/** One cell as a BIFF5 record: LABEL (8-bit text) or NUMBER (IEEE double). */
function cell(ref: string, v: string | number): Buffer {
  if (typeof v === "number") {
    const b = Buffer.alloc(14);
    b.writeUInt16LE(row(ref), 0);
    b.writeUInt16LE(col(ref), 2);
    b.writeDoubleLE(v, 6);
    return record(0x0203, b);
  }
  const text = Buffer.from(v, "latin1");
  const b = Buffer.alloc(8 + text.length);
  b.writeUInt16LE(row(ref), 0);
  b.writeUInt16LE(col(ref), 2);
  b.writeUInt16LE(text.length, 6);
  text.copy(b, 8);
  return record(0x0204, b);
}

/** An Excel 5.0 workbook (OLE2 container, "Book" stream) with one worksheet holding `cells`. */
export function writeXls(cells: Cells, opts: { extraRecords?: Buffer[]; version?: number } = {}): Buffer {
  const stream = Buffer.concat([
    bof(0x0005, opts.version),
    record(0x000a, Buffer.alloc(0)),
    bof(0x0010, opts.version),
    ...Object.entries(cells).map(([ref, v]) => cell(ref, v)),
    ...(opts.extraRecords ?? []),
    record(0x000a, Buffer.alloc(0)),
  ]);
  const cfb = CFB.utils.cfb_new();
  CFB.utils.cfb_add(cfb, "Book", stream);
  return Buffer.from(CFB.write(cfb, { type: "buffer" }) as Uint8Array);
}

/** The same cells as an .xlsx (what you get if someone opens the export in Excel and saves it). */
export async function writeXlsx(cells: Cells): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Sheet1");
  for (const [ref, v] of Object.entries(cells)) ws.getCell(ref).value = v;
  return Buffer.from(await wb.xlsx.writeBuffer());
}

export interface BsAccount {
  account: string;
  month: number;
  balance: number;
}
export interface BsSpec {
  company?: string;
  title?: string; // e.g. "Balance Sheet as at 31-Mar-2026"
  period?: string; // e.g. "2026-03"
  assets: Record<string, BsAccount[]>; // heading -> accounts
  fundsAndLiabilities: Record<string, BsAccount[]>;
  /** Override the printed grand totals (to test a report that does not add up). */
  totalAssets?: number;
  totalFundsAndLiabilities?: number;
}

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

export function balanceSheetCells(s: BsSpec): Cells {
  const c: Cells = {
    A1: s.company ?? "TEST FINANCE CO",
    E1: s.title ?? "Balance Sheet as at 31-Mar-2026",
    J1: 46331,
    I2: "Run Date :",
    J3: "Page -1 of 1",
    A4: "Accounting Period :",
    C4: `${s.period ?? "2026-03"} `,
    A7: "Account",
    G7: "Period ",
    I7: "Year-to-Date ",
  };
  let r = 9;
  const section = (title: string, groups: Record<string, BsAccount[]>) => {
    c[`A${r++}`] = title;
    for (const [heading, accounts] of Object.entries(groups)) {
      c[`A${r}`] = heading;
      r += 2;
      for (const a of accounts) {
        c[`A${r}`] = a.account;
        c[`H${r}`] = a.month;
        c[`J${r}`] = a.balance;
        r++;
      }
      c[`H${r}`] = sum(accounts.map((a) => a.month)); // unlabelled subtotal row
      c[`J${r}`] = sum(accounts.map((a) => a.balance));
      r += 2;
    }
  };
  const all = (g: Record<string, BsAccount[]>) => Object.values(g).flat();
  section("Assets", s.assets);
  c[`A${r}`] = "Total Assets"; // the real report prints this total in G/I, one column left of the accounts
  c[`G${r}`] = -sum(all(s.assets).map((a) => a.month));
  c[`I${r}`] = s.totalAssets ?? sum(all(s.assets).map((a) => a.balance));
  r += 5;
  section("ShareHolders Funds", s.fundsAndLiabilities);
  c[`A${r}`] = "Total Shareholders Funds & Liabilities";
  c[`G${r}`] = sum(all(s.fundsAndLiabilities).map((a) => a.month));
  c[`I${r}`] = s.totalFundsAndLiabilities ?? sum(all(s.fundsAndLiabilities).map((a) => a.balance));
  return c;
}

export interface IsAccount {
  account: string;
  month: number; // income +, expense -
  ytd: number; // income +, expense -
}
export interface IsSpec {
  company?: string;
  title?: string;
  period?: string;
  groups: Record<string, IsAccount[]>;
  netProfitYtd?: number; // override the printed Net Profit
}

export function incomeStatementCells(s: IsSpec): Cells {
  const c: Cells = {
    F1: s.title ?? "Income Statement as at 31-Mar-2026",
    A2: s.company ?? "TEST FINANCE CO",
    J2: "Run Date:",
    K2: 46331,
    A4: "Accounting Period:",
    C4: `${s.period ?? "2026-03"} `,
    K4: "Page 1 of 1",
    F7: "(----------------------------Period Balance----------------------)",
    J7: "(-------------Year-To-Date Balance------------)",
    F8: "DR Balance",
    G8: "CR Balance",
    H8: "Period Net",
    I8: "DR Balance",
    K8: "CR Balance",
  };
  let r = 10;
  for (const [heading, accounts] of Object.entries(s.groups)) {
    c[`A${r++}`] = heading;
    for (const a of accounts) {
      // As exported: period DR (F) and CR (G) positive, net in H; YTD DR in J is negative, YTD CR in K positive.
      c[`A${r}`] = a.account;
      c[`F${r}`] = a.month < 0 ? -a.month : 0;
      c[`G${r}`] = a.month > 0 ? a.month : 0;
      c[`H${r}`] = a.month;
      c[`J${r}`] = a.ytd < 0 ? a.ytd : 0;
      c[`K${r}`] = a.ytd > 0 ? a.ytd : 0;
      r++;
    }
    c[`H${r}`] = sum(accounts.map((a) => a.month));
    r++;
  }
  const all = Object.values(s.groups).flat();
  r++;
  c[`D${r}`] = "Net Profit";
  c[`G${r}`] = 0;
  c[`I${r}`] = sum(all.map((a) => a.month));
  c[`K${r}`] = s.netProfitYtd ?? sum(all.map((a) => a.ytd));
  return c;
}

/** A small ledger that balances: assets 1,556 = funds & liabilities 1,556; profit 15 for the month, 56 for the year. */
export const SAMPLE_BS: BsSpec = {
  assets: {
    "Balances with other Banks": [
      { account: "Bank Alpha", month: 10, balance: 400 },
      { account: "Bank  Beta", month: -4, balance: 206 }, // double space, as some real account names have
    ],
    "Loans and Advances": [
      { account: "Term Loans", month: 100, balance: 1000 },
      { account: "Provision for impairment", month: 0, balance: -50 },
    ],
  },
  fundsAndLiabilities: {
    "Share Capital": [{ account: "Paid-up Capital", month: 0, balance: 500 }],
    "General Reserves": [{ account: "Profit for the year", month: 15, balance: 56 }],
    Borrowings: [{ account: "Borrowing from Lender A", month: 50, balance: 900 }],
    "Other Liabilities": [{ account: "Accruals", month: 41, balance: 100 }],
  },
};

export const SAMPLE_IS: IsSpec = {
  groups: {
    "Interest Income": [{ account: "Interest on Term Loans", month: 30, ytd: 90 }],
    "Interest Expenses": [{ account: "Interest on Borrowing A", month: -10, ytd: -25 }],
    "Staff Expenses": [{ account: "Salaries", month: -5, ytd: -9 }],
  },
};

export interface MappingRow {
  account: string;
  proposed: string;
  sign: number;
  confirmed?: string | number;
}

/** Mapping workbook in the layout of the draft sent to the finance team ("BS mapping" / "IS mapping" sheets). */
export async function mappingWorkbook(bs: MappingRow[], is: MappingRow[], opts: { absoluteCommentLinks?: boolean } = {}): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.addWorksheet("Read me").getCell("B1").value = "DRAFT";
  const headers = ["Ledger heading", "Ledger account", "Ledger: movement", "Ledger: balance", "Proposed MFCR line", "MFCR line description",
    "Sign", "Question", "Confirmed code", "Code used", "Reported: month", "Reported: YTD / balance", "Side", "Finance team comment"];
  for (const [name, rows] of [["BS mapping", bs], ["IS mapping", is]] as const) {
    const ws = wb.addWorksheet(name);
    ws.addRow(headers);
    ws.getCell("I1").note = "Type a line code here to override the proposal.";
    for (const r of rows) {
      ws.addRow(["x", r.account, 0, 0, r.proposed, "", r.sign, "", r.confirmed ?? null, { formula: 'IF(I2="",E2,I2)' }]);
    }
    ws.addRow([]);
    ws.addRow(["", "Total (signed ledger balances)", { formula: "SUM(C2:C9)" }]); // below the table, as in the draft
  }
  const file = Buffer.from(await wb.xlsx.writeBuffer());
  return opts.absoluteCommentLinks ? absoluteLinks(file) : file;
}

/** Rewrites worksheet relationship targets as absolute part names ("/xl/comments1.xml"), as openpyxl writes them. */
function absoluteLinks(xlsx: Buffer): Buffer {
  const files = unzipSync(xlsx);
  for (const name of Object.keys(files).filter((n) => /^xl\/worksheets\/_rels\/.*\.rels$/.test(n))) {
    files[name] = strToU8(strFromU8(files[name]).replace(/Target="\.\.\/([^"]+)"/g, 'Target="/xl/$1"'));
  }
  return Buffer.from(zipSync(files));
}

export const SAMPLE_BS_MAP: MappingRow[] = [
  { account: "Bank Alpha", proposed: "10170", sign: 1 },
  { account: "Bank Beta", proposed: "10170", sign: 1 },
  { account: "Term Loans", proposed: "11860", sign: 1 },
  { account: "Provision for impairment", proposed: "11920", sign: -1 },
  { account: "Paid-up Capital", proposed: "20520", sign: 1 },
  { account: "Profit for the year", proposed: "20670", sign: 1 },
  { account: "Borrowing from Lender A", proposed: "20170", sign: 1, confirmed: 20160 }, // finance team corrected it
  { account: "Accruals", proposed: "20340", sign: 1 },
];
export const SAMPLE_IS_MAP: MappingRow[] = [
  { account: "Interest on Term Loans", proposed: "30120", sign: 1 },
  { account: "Interest on Borrowing A", proposed: "30200", sign: -1 },
  { account: "Salaries", proposed: "30480", sign: -1 },
];

/** What MFCR300 / MFCR1000 should show for SAMPLE_BS / SAMPLE_IS under the sample mapping. */
export const SAMPLE_MFCR300: Record<string, number> = {
  "10170": 606, "11860": 1000, "11920": 50, "20520": 500, "20670": 56, "20160": 900, "20340": 100,
};
export const SAMPLE_MFCR1000: Record<string, [number, number]> = { "30120": [30, 90], "30200": [10, 25], "30480": [5, 9] };

/**
 * The sample return with the given MFCR300 AMOUNTs and MFCR1000 CURRENT_MONTH / YEAR_TO_DATE written onto the
 * rows with those codes. Other lines keep the fixture's values (they are not compared).
 */
export async function returnWithAmounts(mfcr300: Record<string, number>, mfcr1000: Record<string, [number, number]>): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(fixture as unknown as ArrayBuffer);
  const write = (sheet: string, values: Record<string, number[]>, columns: string[]) => {
    const ws = wb.getWorksheet(sheet)!;
    const header = ws.getRow(8);
    const at = (name: string) => (header.values as unknown[]).indexOf(name);
    const todo = new Set(Object.keys(values));
    ws.eachRow((r, n) => {
      const code = String(r.getCell(at("CODE")).value ?? "");
      if (n > 8 && code in values) {
        columns.forEach((c, i) => (r.getCell(at(c)).value = values[code][i]));
        todo.delete(code);
      }
    });
    if (todo.size) throw new Error(`${sheet} has no rows for ${[...todo].join(", ")}`);
  };
  write("MFCR300", Object.fromEntries(Object.entries(mfcr300).map(([k, v]) => [k, [v]])), ["AMOUNT"]);
  write("MFCR1000", mfcr1000, ["CURRENT_MONTH", "YEAR_TO_DATE"]);
  return Buffer.from(await wb.xlsx.writeBuffer());
}
