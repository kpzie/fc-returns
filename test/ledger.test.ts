import { describe, it, expect } from "vitest";
import { parseLedgerReport, LedgerFormatError } from "@/lib/ledger/report";
import { parseLedgerMapping } from "@/lib/ledger/mapping";
import { crossCheck } from "@/lib/ledger/cross-check";
import { checkAgainstLedger } from "@/lib/ledger";
import type { Actor } from "@/lib/auth/roles";
import { fixture } from "./helpers/fixture-copy";
import { parseWorkbook } from "@/lib/returns/parse";
import {
  SAMPLE_BS, SAMPLE_BS_MAP, SAMPLE_IS, SAMPLE_IS_MAP, SAMPLE_MFCR1000, SAMPLE_MFCR300,
  balanceSheetCells, incomeStatementCells, mappingWorkbook, returnWithAmounts, writeXls, writeXlsx,
} from "./helpers/ledger-files";

const bsFile = (spec = SAMPLE_BS) => writeXls(balanceSheetCells(spec));
const isFile = (spec = SAMPLE_IS) => writeXls(incomeStatementCells(spec));

describe("ledger report (.xls export of the accounting system)", () => {
  it("reads the balance sheet: company, date, period, each account with its heading and side", async () => {
    const r = await parseLedgerReport(bsFile());
    expect(r).toMatchObject({ kind: "balance-sheet", company: "TEST FINANCE CO", asAt: "2026-03-31", period: "2026-03", issues: [] });
    expect(r.accounts).toHaveLength(8);
    expect(r.accounts[0]).toEqual({ row: 12, heading: "Balances with other Banks", side: "assets", account: "Bank Alpha", month: 10, ytd: 400 });
    expect(r.accounts.find((a) => a.account === "Accruals")).toMatchObject({ side: "funds-and-liabilities", heading: "Other Liabilities", ytd: 100 });
  });

  it("reads the income statement: month = Period Net, year to date = YTD CR + YTD DR (DR is exported negative)", async () => {
    const r = await parseLedgerReport(isFile());
    expect(r).toMatchObject({ kind: "income-statement", company: "TEST FINANCE CO", asAt: "2026-03-31", period: "2026-03", issues: [] });
    expect(r.accounts.map((a) => [a.heading, a.account, a.month, a.ytd])).toEqual([
      ["Interest Income", "Interest on Term Loans", 30, 90],
      ["Interest Expenses", "Interest on Borrowing A", -10, -25],
      ["Staff Expenses", "Salaries", -5, -9],
    ]);
  });

  it("reads the same report saved as .xlsx", async () => {
    const r = await parseLedgerReport(await writeXlsx(balanceSheetCells(SAMPLE_BS)));
    expect(r.issues).toEqual([]);
    expect(r.accounts).toHaveLength(8);
  });

  it("flags a balance sheet whose accounts do not add up to its printed totals, or that does not balance", async () => {
    const r = await parseLedgerReport(bsFile({ ...SAMPLE_BS, totalAssets: 1600 }));
    expect(r.issues.map((i) => i.rule)).toEqual(["ledger-totals", "ledger-totals"]);
    expect(r.issues[0]).toMatchObject({ severity: "error", row: expect.any(Number) });
    expect(r.issues[0].message).toMatch(/Total Assets.*1,600\.00.*1,556\.00/);
    expect(r.issues[1].message).toMatch(/does not balance/);
  });

  it("flags an income statement whose accounts do not add up to its Net Profit", async () => {
    const r = await parseLedgerReport(isFile({ ...SAMPLE_IS, netProfitYtd: 60 }));
    expect(r.issues).toEqual([expect.objectContaining({ severity: "error", rule: "ledger-totals" })]);
  });

  it("refuses files that are not a ledger report, with a reason", async () => {
    await expect(parseLedgerReport(Buffer.from("not a spreadsheet"))).rejects.toThrow(LedgerFormatError);
    await expect(parseLedgerReport(writeXls({ A1: "Trial Balance" }))).rejects.toThrow(/Balance Sheet.*Income Statement/);
    // An Excel 97+ .xls (shared strings) is a different format from the export: say so rather than misread it.
    await expect(parseLedgerReport(writeXls(balanceSheetCells(SAMPLE_BS), { version: 0x0600 }))).rejects.toThrow(/Excel 5\.0/);
  });
});

describe("ledger mapping workbook", () => {
  it("uses the confirmed code where the finance team gave one, else the proposed code", async () => {
    const m = await parseLedgerMapping(await mappingWorkbook(SAMPLE_BS_MAP, SAMPLE_IS_MAP));
    expect(m.issues).toEqual([]);
    expect(m.entries.filter((e) => e.report === "balance-sheet")).toHaveLength(8);
    expect(m.entries.find((e) => e.account === "Borrowing from Lender A")).toEqual({
      report: "balance-sheet", account: "Borrowing from Lender A", code: "20160", sign: 1, confirmed: true, row: 8,
    });
    expect(m.entries.find((e) => e.account === "Salaries")).toMatchObject({ report: "income-statement", code: "30480", sign: -1, confirmed: false });
  });

  it("flags rows without a code, signs other than 1 / -1, and accounts listed twice", async () => {
    const m = await parseLedgerMapping(
      await mappingWorkbook(
        [
          { account: "A", proposed: "", sign: 1 },
          { account: "B", proposed: "10170", sign: 2 },
          { account: "C", proposed: "10170", sign: 1 },
          { account: "c ", proposed: "11860", sign: 1 },
        ],
        [],
      ),
    );
    expect(m.issues.map((i) => [i.rule, i.sheet, i.row])).toEqual([
      ["mapping-code", "BS mapping", 2],
      ["mapping-sign", "BS mapping", 3],
      ["mapping-duplicate", "BS mapping", 5],
    ]);
  });

  it("reads a mapping workbook whose cell comments are linked by absolute path (as the draft was written)", async () => {
    const m = await parseLedgerMapping(await mappingWorkbook(SAMPLE_BS_MAP, SAMPLE_IS_MAP, { absoluteCommentLinks: true }));
    expect(m.issues).toEqual([]);
    expect(m.entries).toHaveLength(11);
  });

  it("refuses a workbook without the mapping sheets", async () => {
    await expect(parseLedgerMapping(await writeXlsx({ A1: "x" }))).rejects.toThrow(/BS mapping/);
  });
});

describe("cross-check of a return against the ledger", () => {
  async function run(opts: { mfcr300?: Record<string, number>; mfcr1000?: Record<string, [number, number]>; bs?: typeof SAMPLE_BS } = {}) {
    const ret = await parseWorkbook(await returnWithAmounts(opts.mfcr300 ?? SAMPLE_MFCR300, opts.mfcr1000 ?? SAMPLE_MFCR1000));
    const bs = await parseLedgerReport(bsFile(opts.bs));
    const is = await parseLedgerReport(isFile());
    const mapping = await parseLedgerMapping(await mappingWorkbook(SAMPLE_BS_MAP, SAMPLE_IS_MAP));
    return crossCheck(ret, { balanceSheet: bs, incomeStatement: is, mapping });
  }

  it("matches every mapped line when the return agrees with the ledger", async () => {
    const r = await run();
    expect(r.issues).toEqual([]);
    expect(r.lines).toHaveLength(7 + 3 * 2);
    expect(r.lines.every((l) => l.difference === 0)).toBe(true);
    expect(r.lines.find((l) => l.code === "10170")).toMatchObject({
      sheet: "MFCR300", column: "AMOUNT", description: "Banks in Nigeria (Specify MFCR 302)", returnAmount: 606, ledgerAmount: 606,
      accounts: ["Bank Alpha", "Bank  Beta"], row: expect.any(Number),
    });
    // Expenses and impairment are positive on the CBN lines (sign -1 applied to the ledger's negative amounts).
    expect(r.lines.find((l) => l.code === "11920")).toMatchObject({ ledgerAmount: 50 });
    expect(r.lines.filter((l) => l.code === "30200").map((l) => [l.column, l.ledgerAmount])).toEqual([
      ["CURRENT_MONTH", 10],
      ["YEAR_TO_DATE", 25],
    ]);
  });

  it("warns on each line where the return differs from the ledger, with sheet, column and Excel row", async () => {
    const r = await run({ mfcr300: { ...SAMPLE_MFCR300, "10170": 600 }, mfcr1000: { ...SAMPLE_MFCR1000, "30480": [5, 10] } });
    expect(r.issues).toEqual([
      expect.objectContaining({ severity: "warning", rule: "ledger-difference", sheet: "MFCR300", column: "AMOUNT", row: r.lines.find((l) => l.code === "10170")!.row }),
      expect.objectContaining({ severity: "warning", rule: "ledger-difference", sheet: "MFCR1000", column: "YEAR_TO_DATE" }),
    ]);
    expect(r.issues[0].message).toMatch(/10170.*600\.00.*606\.00.*-6\.00/);
    expect(r.lines.find((l) => l.code === "10170")!.difference).toBe(-6);
  });

  it("cannot be trusted when a ledger account is unmapped, a code is not on the return, or the dates differ", async () => {
    const bs = structuredClone(SAMPLE_BS);
    bs.assets["Balances with other Banks"].push({ account: "Bank Gamma", month: 0, balance: 0 });
    bs.fundsAndLiabilities["Other Liabilities"].push({ account: "Suspense", month: 0, balance: 0 });
    const r = await run({ bs: { ...bs, title: "Balance Sheet as at 30-Apr-2026" } });
    expect(r.issues.filter((i) => i.severity === "error").map((i) => i.rule)).toEqual([
      "ledger-period",
      "ledger-unmapped",
      "ledger-unmapped",
    ]);
    expect(r.issues.find((i) => i.rule === "ledger-period")!.message).toMatch(/2026-04-30.*2026-03-31/);
  });

  it("flags mapping codes that are not lines of the return", async () => {
    const ret = await parseWorkbook(await returnWithAmounts(SAMPLE_MFCR300, SAMPLE_MFCR1000));
    const mapping = await parseLedgerMapping(
      await mappingWorkbook(SAMPLE_BS_MAP.map((m) => (m.account === "Accruals" ? { ...m, proposed: "99999" } : m)), SAMPLE_IS_MAP),
    );
    const r = crossCheck(ret, { balanceSheet: await parseLedgerReport(bsFile()), incomeStatement: await parseLedgerReport(isFile()), mapping });
    expect(r.issues).toEqual([expect.objectContaining({ severity: "error", rule: "mapping-code", sheet: "BS mapping", row: 9 })]);
  });
});

describe("checkAgainstLedger (what the app calls)", () => {
  const viewer: Actor = { id: "u1", email: "viewer@example.test", roles: ["approver"] };

  it("works out which file is which report and runs the cross-check", async () => {
    const ret = await parseWorkbook(await returnWithAmounts(SAMPLE_MFCR300, SAMPLE_MFCR1000));
    const mapping = await mappingWorkbook(SAMPLE_BS_MAP, SAMPLE_IS_MAP);
    const r = await checkAgainstLedger(ret, { reports: [isFile(), bsFile()], mapping }, viewer);
    expect(r.issues).toEqual([]);
    expect(r.ledger).toEqual({ company: "TEST FINANCE CO", asAt: "2026-03-31", period: "2026-03" });
    expect(r.mappingConfirmed).toEqual({ confirmed: 1, total: 11 });
  });

  it("needs one balance sheet and one income statement", async () => {
    const ret = await parseWorkbook(fixture);
    const mapping = await mappingWorkbook(SAMPLE_BS_MAP, SAMPLE_IS_MAP);
    await expect(checkAgainstLedger(ret, { reports: [bsFile(), bsFile()], mapping }, viewer)).rejects.toThrow(/income statement/i);
  });

  it("refuses users without a role", async () => {
    const ret = await parseWorkbook(fixture);
    const mapping = await mappingWorkbook(SAMPLE_BS_MAP, SAMPLE_IS_MAP);
    await expect(checkAgainstLedger(ret, { reports: [bsFile(), isFile()], mapping }, { ...viewer, roles: [] })).rejects.toMatchObject({ status: 403 });
    await expect(checkAgainstLedger(ret, { reports: [bsFile(), isFile()], mapping }, null)).rejects.toMatchObject({ status: 401 });
  });
});
