import { describe, it, expect, beforeEach } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { ingestWorkbook, submitReturn } from "@/lib/returns/ingest";
import { FileStore } from "@/lib/store/file-store";
import type { Actor } from "@/lib/auth/roles";
import type { Issue } from "@/lib/returns/types";
import { fixtureCopy } from "./helpers/fixture-copy";

/**
 * MFCR1000: YEAR_TO_DATE = last month's YEAR_TO_DATE + this month's CURRENT_MONTH, line by line.
 * The sample return has YTD = month on every line, i.e. it looks like the first month of a financial year.
 */
const uploader: Actor = { id: "11111111-1111-1111-1111-111111111111", email: "uploader@example.test", roles: ["uploader"] };
const approver: Actor = { id: "22222222-2222-2222-2222-222222222222", email: "approver@example.test", roles: ["approver"] };

let store: FileStore;
beforeEach(() => {
  store = new FileStore(mkdtempSync(path.join(tmpdir(), "fc-store-")));
});

const february = () => fixtureCopy({ asAt: "2026-02-28" });
/** March continuing February: YTD = February YTD (= the same month figures) + March's month. */
const march = (adjust: (code: string) => number = () => 0) =>
  fixtureCopy({ asAt: "2026-03-31", mfcr1000Ytd: (code, cm, ytd) => ytd + cm + adjust(code) });
const crossPeriod = (r: { issues: Issue[] }) => r.issues.filter((i) => i.rule === "cross-period");

describe("cross-period check (MFCR1000 year to date)", () => {
  it("passes when this month's YTD is last month's YTD plus this month", async () => {
    await ingestWorkbook(await february(), "feb.xlsx", store, uploader);
    expect(crossPeriod(await ingestWorkbook(await march(), "mar.xlsx", store, uploader))).toEqual([]);
  });

  it("warns on each line that does not follow from last month, with the Excel row and both figures", async () => {
    const feb = await ingestWorkbook(await february(), "feb.xlsx", store, uploader);
    const mar = await ingestWorkbook(await march((code) => (code === "30120" ? 10 : 0)), "mar.xlsx", store, uploader);
    const issues = crossPeriod(mar);
    expect(issues).toEqual([
      expect.objectContaining({ severity: "warning", sheet: "MFCR1000", column: "YEAR_TO_DATE", row: expect.any(Number) }),
    ]);
    expect(issues[0]).toMatchObject({ message: expect.stringMatching(/30120.*615\.00.*302\.50.*2026-02-28, version 1.*302\.50.*605\.00.*10\.00/) });
    expect(feb.id).toBeTruthy();
    expect(mar.counts.warnings).toBeGreaterThanOrEqual(1);
  });

  it("is only a warning: it adds no errors, so it never blocks export or submission", async () => {
    const alone = await ingestWorkbook(await march(() => 1), "mar-alone.xlsx", new FileStore(mkdtempSync(path.join(tmpdir(), "fc-store-"))), uploader);
    await ingestWorkbook(await february(), "feb.xlsx", store, uploader);
    const mar = await ingestWorkbook(await march(() => 1), "mar.xlsx", store, uploader);
    expect(crossPeriod(mar).length).toBeGreaterThan(0);
    expect(crossPeriod(mar).every((i) => i.severity === "warning")).toBe(true);
    expect(mar.counts.errors).toBe(alone.counts.errors);
    expect(mar.status).toBe(alone.status);
  });

  it("treats a month where YTD equals the month on every line as the start of a financial year", async () => {
    await ingestWorkbook(await february(), "feb.xlsx", store, uploader);
    const restart = await ingestWorkbook(await fixtureCopy({ asAt: "2026-03-31" }), "mar.xlsx", store, uploader);
    expect(crossPeriod(restart)).toEqual([]);
  });

  it("does nothing without last month's return (first upload, or a gap)", async () => {
    await ingestWorkbook(await fixtureCopy({ asAt: "2026-01-31" }), "jan.xlsx", store, uploader);
    expect(crossPeriod(await ingestWorkbook(await march(() => 5), "mar.xlsx", store, uploader))).toEqual([]);
  });

  it("compares with the submitted version of last month when there is one, else the latest", async () => {
    const v1 = await ingestWorkbook(await february(), "feb.xlsx", store, uploader);
    await submitReturn(v1.id, store, approver);
    // A later February version that doubles every YTD; March should still follow the submitted version 1.
    await ingestWorkbook(await fixtureCopy({ asAt: "2026-02-28", mfcr1000Ytd: (_c, _cm, ytd) => ytd * 2 }), "feb-v2.xlsx", store, uploader);
    expect(crossPeriod(await ingestWorkbook(await march(), "mar.xlsx", store, uploader))).toEqual([]);
  });

  it("only compares returns of the same finance company", async () => {
    await ingestWorkbook(await fixtureCopy({ asAt: "2026-02-28", fcCode: "99999" }), "other.xlsx", store, uploader);
    expect(crossPeriod(await ingestWorkbook(await march(() => 5), "mar.xlsx", store, uploader))).toEqual([]);
  });
});
