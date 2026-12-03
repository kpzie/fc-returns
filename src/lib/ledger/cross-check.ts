import type { Issue, ParsedReturn, ParsedSheet } from "../returns/types";
import { accountKey, MAPPING_SHEETS, type LedgerMapping, type MappingEntry } from "./mapping";
import { REPORT_LABEL, type LedgerReport, type LedgerReportKind } from "./report";

export interface CrossCheckLine {
  sheet: "MFCR300" | "MFCR1000";
  code: string;
  description: string;
  column: "AMOUNT" | "CURRENT_MONTH" | "YEAR_TO_DATE";
  row: number | null; // Excel row on the return sheet
  returnAmount: number; // blank on the return counts as 0
  ledgerAmount: number; // sum of sign x ledger figure over the mapped accounts
  difference: number; // return - ledger, rounded to kobo
  accounts: string[]; // ledger accounts behind the line, as named in the report
}

export interface CrossCheckResult {
  lines: CrossCheckLine[];
  /** error: the comparison is incomplete or not like for like · warning: a line differs from the ledger. */
  issues: Issue[];
}

export interface LedgerInputs {
  balanceSheet: LedgerReport;
  incomeStatement: LedgerReport;
  mapping: LedgerMapping;
}

const TARGET: Record<LedgerReportKind, { sheet: CrossCheckLine["sheet"]; columns: { column: CrossCheckLine["column"]; field: "month" | "ytd" }[] }> = {
  "balance-sheet": { sheet: "MFCR300", columns: [{ column: "AMOUNT", field: "ytd" }] },
  "income-statement": {
    sheet: "MFCR1000",
    columns: [
      { column: "CURRENT_MONTH", field: "month" },
      { column: "YEAR_TO_DATE", field: "ytd" },
    ],
  },
};

const money = (n: number) => n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const kobo = (n: number) => Math.round(n * 100) / 100 || 0;

/**
 * Compares MFCR300 and MFCR1000 on a return with the company's ledger reports, through the finance team's
 * account mapping. Amounts are compared as reported: no unit conversion (naira vs naira thousands is unconfirmed).
 * This is a reconciliation aid: it never changes the return's validation status.
 */
export function crossCheck(ret: ParsedReturn, input: LedgerInputs): CrossCheckResult {
  const issues: Issue[] = [...input.mapping.issues, ...input.balanceSheet.issues, ...input.incomeStatement.issues];
  const lines: CrossCheckLine[] = [];

  for (const report of [input.balanceSheet, input.incomeStatement]) {
    const label = REPORT_LABEL[report.kind];
    const target = TARGET[report.kind];
    if (report.asAt !== ret.asAt) {
      issues.push({ severity: "error", rule: "ledger-period", sheet: label, message: `${label} is as at ${report.asAt} but the return is as at ${ret.asAt}.` });
    }

    const sheet = ret.sheets.find((s) => s.id === target.sheet);
    if (!sheet) {
      issues.push({ severity: "error", rule: "ledger-sheet", sheet: target.sheet, message: `The return has no ${target.sheet} sheet to compare with the ${label.toLowerCase()}.` });
      continue;
    }
    const lineRow = new Map<string, number>();
    sheet.rows.forEach((r, i) => lineRow.set(String(r.CODE ?? ""), i));

    const mapped = new Map<string, MappingEntry>();
    for (const e of input.mapping.entries.filter((e) => e.report === report.kind)) {
      if (!lineRow.has(e.code)) {
        issues.push({ severity: "error", rule: "mapping-code", sheet: MAPPING_SHEETS[report.kind], row: e.row, message: `${MAPPING_SHEETS[report.kind]} row ${e.row}: "${e.account}" is mapped to ${e.code}, which is not a line of ${target.sheet}.` });
      } else mapped.set(accountKey(e.account), e);
    }

    const byCode = new Map<string, { accounts: string[]; month: number; ytd: number }>();
    for (const e of mapped.values()) if (!byCode.has(e.code)) byCode.set(e.code, { accounts: [], month: 0, ytd: 0 });
    for (const a of report.accounts) {
      const e = mapped.get(accountKey(a.account));
      if (!e) {
        if (!input.mapping.entries.some((m) => m.report === report.kind && accountKey(m.account) === accountKey(a.account))) {
          issues.push({ severity: "error", rule: "ledger-unmapped", sheet: label, row: a.row, message: `${label} row ${a.row}: "${a.account}" (${a.heading}) is not in the mapping, so its ${money(a.ytd)} is left out of the comparison. Add it to "${MAPPING_SHEETS[report.kind]}".` });
        }
        continue;
      }
      const t = byCode.get(e.code)!;
      t.accounts.push(a.account);
      t.month += e.sign * a.month;
      t.ytd += e.sign * a.ytd;
    }

    for (const [code, t] of [...byCode.entries()].sort(([a], [b]) => a.localeCompare(b))) {
      const i = lineRow.get(code)!;
      const r = sheet.rows[i];
      for (const { column, field } of target.columns) {
        const reported = typeof r[column] === "number" ? (r[column] as number) : 0;
        const line: CrossCheckLine = {
          sheet: target.sheet,
          code,
          description: String(r.ITEM_DESCRIPTION ?? ""),
          column,
          row: excelRow(sheet, i),
          returnAmount: reported,
          ledgerAmount: kobo(t[field]),
          difference: kobo(reported - t[field]),
          accounts: t.accounts,
        };
        lines.push(line);
        if (line.difference !== 0) {
          issues.push({
            severity: "warning",
            rule: "ledger-difference",
            sheet: target.sheet,
            row: line.row ?? undefined,
            column,
            message: `${target.sheet} ${code} ${column}: return ${money(reported)}, ledger ${money(line.ledgerAmount)} (difference ${money(line.difference)}).`,
          });
        }
      }
    }
  }
  return { lines, issues };
}

const excelRow = (s: ParsedSheet, index: number) => s.headerRow + 1 + index;
