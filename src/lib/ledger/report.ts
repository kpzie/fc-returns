import type { Issue } from "../returns/types";
import { LedgerFormatError, readGrid } from "./grid";

export { LedgerFormatError };

export type LedgerReportKind = "balance-sheet" | "income-statement";

export interface LedgerAccount {
  row: number; // 1-based Excel row in the report
  heading: string; // the ledger group the account is listed under
  side: "assets" | "funds-and-liabilities" | null; // balance sheet only
  account: string;
  /** Income statement: Period Net (income +, expense -). Balance sheet: the "Period" movement, as printed (not used). */
  month: number;
  /** Income statement: year to date (income +, expense -). Balance sheet: the balance at the report date. */
  ytd: number;
}

export interface LedgerReport {
  kind: LedgerReportKind;
  company: string;
  asAt: string; // YYYY-MM-DD, from the title "... as at 31-Oct-2026"
  period: string; // "2026-10", from "Accounting Period"
  accounts: LedgerAccount[];
  /** The report's own arithmetic: accounts must add up to the printed totals. Errors mean figures were misread. */
  issues: Issue[];
}

export const REPORT_LABEL: Record<LedgerReportKind, string> = {
  "balance-sheet": "Ledger balance sheet",
  "income-statement": "Ledger income statement",
};

const A = 0;
const D = 3;
const H = 7;
const I = 8;
const J = 9;
const K = 10;
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const TITLE = /^(balance sheet|income statement) as at (\d{1,2})-([a-z]{3})-(\d{4})$/i;

const num = (v: unknown) => (typeof v === "number" ? v : null);
const money = (n: number) => n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const differs = (a: number, b: number) => Math.abs(a - b) >= 0.005;

/**
 * Reads the Balance Sheet or Income Statement report exported by the company's accounting system.
 * Layout (from the October 2026 reports): title in row 1, company in A1/A2, "Accounting Period" in row 4,
 * one account per row from row 9 with its name in A. Balance sheet amounts are in H (period) and J (balance);
 * income statement amounts in H (Period Net) and J/K (YTD DR, exported negative / YTD CR). A row with only a
 * name is a group heading; rows without a name are subtotals. The printed totals are used to prove the
 * columns were read correctly.
 */
export async function parseLedgerReport(data: Buffer): Promise<LedgerReport> {
  const grid = await readGrid(data);
  const cells = (r: number) => grid.get(r) ?? new Map<number, string | number>();

  let kind: LedgerReportKind | null = null;
  let asAt = "";
  for (let r = 0; r < 4 && !kind; r++) {
    for (const v of cells(r).values()) {
      const m = typeof v === "string" ? v.match(TITLE) : null;
      const month = m ? MONTHS.indexOf(m[3].toLowerCase()) : -1;
      if (m && month >= 0) {
        kind = m[1].toLowerCase() === "balance sheet" ? "balance-sheet" : "income-statement";
        asAt = `${m[4]}-${String(month + 1).padStart(2, "0")}-${m[2].padStart(2, "0")}`;
      }
    }
  }
  if (!kind) {
    throw new LedgerFormatError('Not a ledger report: expected a title like "Balance Sheet as at 31-Oct-2026" or "Income Statement as at 31-Oct-2026" in the first rows.');
  }

  let company = "";
  let period = "";
  for (let r = 0; r < 6; r++) {
    const a = cells(r).get(A);
    if (typeof a !== "string") continue;
    if (/^accounting period/i.test(a)) {
      const v = [...cells(r).entries()].find(([c, x]) => c > A && typeof x === "string")?.[1];
      period = String(v ?? "").trim();
    } else if (!company && !TITLE.test(a)) company = a;
  }

  const lastRow = Math.max(...grid.keys());
  const accounts: LedgerAccount[] = [];
  const totals = new Map<string, { row: number; month: number | null; ytd: number }>();
  let heading = "";
  let side: LedgerAccount["side"] = kind === "balance-sheet" ? "assets" : null;

  for (let r = 0; r <= lastRow; r++) {
    const row = cells(r);
    const name = row.get(A);
    const label = typeof name === "string" ? name : typeof row.get(D) === "string" ? (row.get(D) as string) : null;
    const numbers = [...row.entries()].filter(([, v]) => typeof v === "number").sort(([a], [b]) => a - b).map(([, v]) => v as number);
    if (r < 8 || !label) continue; // header block; unlabelled rows are subtotals
    if (/^(total |net profit)/i.test(label)) {
      if (numbers.length) totals.set(label.toLowerCase(), { row: r + 1, month: kind === "income-statement" ? num(row.get(I)) : null, ytd: numbers[numbers.length - 1] });
      if (/^total assets$/i.test(label)) side = "funds-and-liabilities";
      continue;
    }
    if (typeof name !== "string") continue;
    const month = num(row.get(H));
    const ytd = kind === "balance-sheet" ? num(row.get(J)) : num(row.get(J)) === null && num(row.get(K)) === null ? null : (num(row.get(J)) ?? 0) + (num(row.get(K)) ?? 0);
    if (month === null && ytd === null) {
      heading = name;
      continue;
    }
    accounts.push({ row: r + 1, heading, side, account: name, month: month ?? 0, ytd: ytd ?? 0 });
  }

  const issues: Issue[] = [];
  const sheet = REPORT_LABEL[kind];
  const need = (label: string) => {
    const t = totals.get(label.toLowerCase());
    if (!t) throw new LedgerFormatError(`${sheet}: no "${label}" row was found, so the report layout is not the one expected.`);
    return t;
  };
  const check = (label: string, t: { row: number }, printed: number, added: number, what: string) => {
    if (differs(printed, added)) {
      issues.push({
        severity: "error",
        rule: "ledger-totals",
        sheet,
        row: t.row,
        message: `${sheet}: "${label}" (${what}) is ${money(printed)} but the accounts add up to ${money(added)}. Some figures were not read correctly; check the file is the unedited export.`,
      });
    }
  };
  const add = (xs: LedgerAccount[], f: (a: LedgerAccount) => number) => xs.reduce((s, a) => s + f(a), 0);

  if (kind === "balance-sheet") {
    const assets = need("Total Assets");
    const funds = need("Total Shareholders Funds & Liabilities");
    check("Total Assets", assets, assets.ytd, add(accounts.filter((a) => a.side === "assets"), (a) => a.ytd), "balance");
    check("Total Shareholders Funds & Liabilities", funds, funds.ytd, add(accounts.filter((a) => a.side !== "assets"), (a) => a.ytd), "balance");
    if (differs(assets.ytd, funds.ytd)) {
      issues.push({ severity: "error", rule: "ledger-totals", sheet, row: funds.row, message: `${sheet} does not balance: Total Assets ${money(assets.ytd)}, Total Shareholders Funds & Liabilities ${money(funds.ytd)}.` });
    }
  } else {
    const profit = need("Net Profit");
    check("Net Profit", profit, profit.month ?? 0, add(accounts, (a) => a.month), "for the month");
    check("Net Profit", profit, profit.ytd, add(accounts, (a) => a.ytd), "year to date");
  }

  return { kind, company, asAt, period, accounts, issues };
}
