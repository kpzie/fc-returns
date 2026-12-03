import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { parseLedgerReport } from "@/lib/ledger/report";
import { parseLedgerMapping, accountKey } from "@/lib/ledger/mapping";

/**
 * Runs the ledger reader on the client's real export, which must never be committed. Skipped unless the paths
 * are given: LEDGER_BS_XLS, LEDGER_IS_XLS (the accounting system's .xls files) and optionally LEDGER_MAPPING_XLSX.
 */
const env = { bs: process.env.LEDGER_BS_XLS, is: process.env.LEDGER_IS_XLS, mapping: process.env.LEDGER_MAPPING_XLSX };

describe.skipIf(!env.bs || !env.is)("real ledger export", () => {
  it("reads both reports and every account adds up to the printed totals", async () => {
    const bs = await parseLedgerReport(readFileSync(env.bs!));
    const is = await parseLedgerReport(readFileSync(env.is!));
    expect([bs.kind, is.kind]).toEqual(["balance-sheet", "income-statement"]);
    expect(bs.issues).toEqual([]);
    expect(is.issues).toEqual([]);
    expect(bs.asAt).toBe(is.asAt);
    expect(bs.period).toBe(bs.asAt.slice(0, 7));
    expect(bs.accounts.length).toBeGreaterThan(0);
    expect(is.accounts.length).toBeGreaterThan(0);
    // Account names are unique within each report once case and spacing are ignored, so the mapping is unambiguous.
    for (const r of [bs, is]) expect(new Set(r.accounts.map((a) => accountKey(a.account))).size).toBe(r.accounts.length);
  });

  it.skipIf(!env.mapping)("the mapping workbook covers every account", async () => {
    const m = await parseLedgerMapping(readFileSync(env.mapping!));
    expect(m.issues).toEqual([]);
    for (const path of [env.bs!, env.is!]) {
      const r = await parseLedgerReport(readFileSync(path));
      const keys = new Set(m.entries.filter((e) => e.report === r.kind).map((e) => accountKey(e.account)));
      expect(r.accounts.filter((a) => !keys.has(accountKey(a.account))).map((a) => a.account)).toEqual([]);
    }
  });
});
