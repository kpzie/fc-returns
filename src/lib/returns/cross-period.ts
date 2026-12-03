import type { Issue, ParsedReturn, ParsedSheet } from "./types";

/** The return a month's figures are compared with: last month's, as stored. */
export interface PreviousReturn {
  asAt: string;
  version: number;
  parsed: ParsedReturn;
}

const SHEET = "MFCR1000";
const money = (n: number) => n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const amount = (v: unknown) => (typeof v === "number" ? v : 0);
const differs = (a: number, b: number) => Math.abs(a - b) >= 0.005;

/** "2026-03-31" -> "2026-02": the month whose return comes just before. */
export function previousMonth(asAt: string): string {
  const [y, m] = asAt.split("-").map(Number);
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
}

/**
 * MFCR1000 YEAR_TO_DATE must equal last month's YEAR_TO_DATE plus this month's CURRENT_MONTH, line by line.
 * Warning only. The financial year's start month is not known, so a month where YEAR_TO_DATE equals
 * CURRENT_MONTH on every line is taken as the first month of a year and not compared.
 */
export function crossPeriodIssues(current: ParsedReturn, previous: PreviousReturn | null): Issue[] {
  const now = current.sheets.find((s) => s.id === SHEET);
  const before = previous?.parsed.sheets.find((s) => s.id === SHEET);
  if (!now || !before || !previous) return [];
  if (now.rows.every((r) => !differs(amount(r.YEAR_TO_DATE), amount(r.CURRENT_MONTH)))) return [];

  const lastYtd = new Map(before.rows.map((r) => [String(r.CODE ?? ""), amount(r.YEAR_TO_DATE)]));
  const issues: Issue[] = [];
  now.rows.forEach((r, i) => {
    const code = String(r.CODE ?? "");
    if (!code) return;
    const prior = lastYtd.get(code) ?? 0;
    const expected = prior + amount(r.CURRENT_MONTH);
    const reported = amount(r.YEAR_TO_DATE);
    if (!differs(reported, expected)) return;
    const row = excelRow(now, i);
    issues.push({
      severity: "warning",
      rule: "cross-period",
      sheet: SHEET,
      row,
      column: "YEAR_TO_DATE",
      message:
        `${SHEET} ${code} YEAR_TO_DATE is ${money(reported)}, but last month's ${money(prior)} ` +
        `(${previous.asAt}, version ${previous.version}) plus this month's ${money(amount(r.CURRENT_MONTH))} ` +
        `is ${money(expected)} (difference ${money(reported - expected)}).`,
    });
  });
  return issues;
}

const excelRow = (s: ParsedSheet, index: number) => s.headerRow + 1 + index;
