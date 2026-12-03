import ExcelJS from "exceljs";
import type { Issue } from "../returns/types";
import { LedgerFormatError } from "./grid";
import { loadValues } from "./xlsx";
import type { LedgerReportKind } from "./report";

/** One ledger account and the MFCR line it is reported on. */
export interface MappingEntry {
  report: LedgerReportKind;
  account: string;
  code: string; // MFCR300 code for the balance sheet, MFCR1000 code for the income statement
  /** Turns the ledger figure into the amount on the CBN line (e.g. -1 for impairment, depreciation, expenses). */
  sign: 1 | -1;
  /** true when the finance team typed the code in "Confirmed code"; false when the draft proposal is used as is. */
  confirmed: boolean;
  row: number; // Excel row on the mapping sheet
}

export interface LedgerMapping {
  entries: MappingEntry[];
  issues: Issue[];
}

export const MAPPING_SHEETS: Record<LedgerReportKind, string> = { "balance-sheet": "BS mapping", "income-statement": "IS mapping" };

/** Account names are matched ignoring case and repeated spaces ("Bank  A" = "bank a"). */
export const accountKey = (s: string) => s.trim().replace(/\s+/g, " ").toLowerCase();

function plain(v: ExcelJS.CellValue): string | number | null {
  if (v && typeof v === "object" && "result" in v) v = v.result as ExcelJS.CellValue;
  if (v && typeof v === "object" && "richText" in v) v = v.richText.map((p) => p.text).join("");
  if (typeof v === "number") return v;
  if (typeof v === "string") return v.trim() || null;
  return null;
}

/** Codes are text; one typed as a number (20160 or 20160.0) becomes "20160". */
const codeText = (v: string | number | null) => (v === null ? "" : typeof v === "number" ? String(Math.trunc(v)) : v);

/**
 * Reads the GL-to-MFCR mapping workbook (sheets "BS mapping" and "IS mapping", headers in row 1).
 * Columns are found by header: "Ledger account", "Proposed MFCR line", "Sign", "Confirmed code".
 */
export async function parseLedgerMapping(data: Buffer): Promise<LedgerMapping> {
  let wb: ExcelJS.Workbook;
  try {
    wb = await loadValues(data);
  } catch {
    throw new LedgerFormatError("The mapping must be the .xlsx mapping workbook.");
  }
  const entries: MappingEntry[] = [];
  const issues: Issue[] = [];

  for (const [report, sheet] of Object.entries(MAPPING_SHEETS) as [LedgerReportKind, string][]) {
    const ws = wb.getWorksheet(sheet);
    if (!ws) throw new LedgerFormatError(`The mapping workbook needs the sheets "BS mapping" and "IS mapping"; "${sheet}" is missing.`);
    const header = new Map<string, number>();
    ws.getRow(1).eachCell((c, n) => {
      const v = plain(c.value);
      if (typeof v === "string") header.set(v.toLowerCase(), n);
    });
    const at = (name: string) => {
      const n = header.get(name.toLowerCase());
      if (!n) throw new LedgerFormatError(`"${sheet}" has no "${name}" column in row 1.`);
      return n;
    };
    const cols = { account: at("Ledger account"), proposed: at("Proposed MFCR line"), sign: at("Sign"), confirmed: at("Confirmed code") };
    const seen = new Map<string, number>();

    // The table ends at the first row without an account (a totals row may follow after a blank row).
    for (let n = 2; n <= ws.rowCount; n++) {
      const row = ws.getRow(n);
      const account = plain(row.getCell(cols.account).value);
      if (typeof account !== "string") break;
      const confirmed = codeText(plain(row.getCell(cols.confirmed).value));
      const code = confirmed || codeText(plain(row.getCell(cols.proposed).value));
      const sign = plain(row.getCell(cols.sign).value);
      const where = { sheet, row: n };
      const key = accountKey(account);
      if (seen.has(key)) {
        issues.push({ severity: "error", rule: "mapping-duplicate", ...where, message: `${sheet} row ${n}: "${account}" is already mapped on row ${seen.get(key)}.` });
        continue;
      }
      seen.set(key, n);
      if (!/^\d+$/.test(code)) {
        issues.push({ severity: "error", rule: "mapping-code", ...where, column: "Confirmed code", message: `${sheet} row ${n}: "${account}" has no MFCR line code.` });
        continue;
      }
      if (sign !== 1 && sign !== -1) {
        issues.push({ severity: "error", rule: "mapping-sign", ...where, column: "Sign", message: `${sheet} row ${n}: "${account}" has sign ${sign ?? "(blank)"}; use 1 or -1.` });
        continue;
      }
      entries.push({ report, account, code, sign, confirmed: !!confirmed, row: n });
    }
  }
  return { entries, issues };
}
