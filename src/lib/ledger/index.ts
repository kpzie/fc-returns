import { authorize, type Actor } from "../auth/roles";
import type { ParsedReturn } from "../returns/types";
import { crossCheck, type CrossCheckResult } from "./cross-check";
import { LedgerFormatError } from "./grid";
import { parseLedgerMapping } from "./mapping";
import { parseLedgerReport } from "./report";

export { LedgerFormatError };

export interface LedgerCheckResult extends CrossCheckResult {
  ledger: { company: string; asAt: string; period: string };
  mappingConfirmed: { confirmed: number; total: number };
}

/**
 * Cross-checks a stored return against the ledger reports and mapping workbook a user uploaded.
 * Read-only: nothing is stored and the return's status is unchanged, so anyone who may view returns may run it.
 */
export async function checkAgainstLedger(
  ret: ParsedReturn,
  files: { reports: Buffer[]; mapping: Buffer },
  actor: Actor | null,
): Promise<LedgerCheckResult> {
  authorize(actor, "view");
  const reports = await Promise.all(files.reports.map(parseLedgerReport));
  const balanceSheet = reports.filter((r) => r.kind === "balance-sheet");
  const incomeStatement = reports.filter((r) => r.kind === "income-statement");
  if (reports.length !== 2 || balanceSheet.length !== 1 || incomeStatement.length !== 1) {
    throw new LedgerFormatError(
      `Upload one Balance Sheet and one Income Statement from the accounting system (got ${balanceSheet.length} balance sheet(s), ${incomeStatement.length} income statement(s)).`,
    );
  }
  const mapping = await parseLedgerMapping(files.mapping);
  const result = crossCheck(ret, { balanceSheet: balanceSheet[0], incomeStatement: incomeStatement[0], mapping });
  const { company, asAt, period } = balanceSheet[0];
  return {
    ...result,
    ledger: { company, asAt, period },
    mappingConfirmed: { confirmed: mapping.entries.filter((e) => e.confirmed).length, total: mapping.entries.length },
  };
}
