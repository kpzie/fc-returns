import { readFileSync } from "node:fs";
import path from "node:path";
import ExcelJS from "exceljs";

export const fixture = readFileSync(path.join(__dirname, "../fixtures/sample-return.xlsx"));

/**
 * A copy of the sample return with FC_CODE (C4) replaced on every sheet. Optionally breaks the MFCR304
 * schedule so MFCR300 no longer reconciles (the same edit test/ingest.test.ts uses for a needs-fixes version).
 */
export async function fixtureCopy(opts: {
  fcCode?: string;
  breakReconciliation?: boolean;
  /** New AS_AT (C6) on every sheet, e.g. "2026-02-28". */
  asAt?: string;
  /** New MFCR1000 YEAR_TO_DATE per line, from the line's code and its (unchanged) CURRENT_MONTH and YEAR_TO_DATE. */
  mfcr1000Ytd?: (code: string, currentMonth: number, ytd: number) => number;
}): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(fixture as unknown as ArrayBuffer);
  wb.worksheets.forEach((ws) => {
    if (opts.fcCode) ws.getCell("C4").value = opts.fcCode;
    if (opts.asAt) ws.getCell("C6").value = opts.asAt;
  });
  if (opts.mfcr1000Ytd) {
    wb.getWorksheet("MFCR1000")!.eachRow((r, n) => {
      if (n <= 8 || r.getCell("B").value === null) return; // CODE B, CURRENT_MONTH D, YEAR_TO_DATE E
      r.getCell("E").value = opts.mfcr1000Ytd!(String(r.getCell("B").value), Number(r.getCell("D").value ?? 0), Number(r.getCell("E").value ?? 0));
    });
  }
  if (opts.breakReconciliation) wb.getWorksheet("MFCR304")!.getCell("J9").value = 1;
  return Buffer.from(await wb.xlsx.writeBuffer());
}
