import * as CFB from "cfb";
import type ExcelJS from "exceljs";
import { loadValues } from "./xlsx";

/** Cell values of one worksheet: grid.get(row)?.get(col), both 0-based. Text is trimmed; blank cells are absent. */
export type Grid = Map<number, Map<number, string | number>>;

export class LedgerFormatError extends Error {}

const OLE_MAGIC = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);

/** First worksheet of an .xls (as the accounting system exports it) or of an .xlsx (the same file re-saved in Excel). */
export async function readGrid(data: Buffer): Promise<Grid> {
  if (data.subarray(0, 8).equals(OLE_MAGIC)) return readBiff5(data);
  if (data.subarray(0, 2).toString("latin1") === "PK") return readXlsx(data);
  throw new LedgerFormatError("This is not an Excel file (.xls or .xlsx).");
}

function put(g: Grid, r: number, c: number, v: string | number) {
  if (typeof v === "string") {
    v = v.trim();
    if (!v) return;
  }
  let row = g.get(r);
  if (!row) g.set(r, (row = new Map()));
  row.set(c, v);
}

const BOF = 0x0809;
const EOF = 0x000a;
const NUMBER = 0x0203;
const LABEL = 0x0204;
const WORKSHEET = 0x0010;
const BIFF5 = 0x0500;
/** Cell records this reader does not decode. Failing on them beats silently dropping figures. */
const UNSUPPORTED_CELLS: Record<number, string> = {
  0x00fd: "LABELSST", 0x027e: "RK", 0x00bd: "MULRK", 0x0006: "FORMULA", 0x00d6: "RSTRING", 0x0205: "BOOLERR",
};
const latin = new TextDecoder("windows-1252");

/**
 * Excel 5.0 (BIFF5) reader for what the accounting system writes: NUMBER and LABEL cells in one worksheet.
 * Anything else that holds cell values is refused with a reason.
 */
function readBiff5(data: Buffer): Grid {
  let stream: Buffer;
  try {
    const cfb = CFB.read(data, { type: "buffer" });
    const entry = CFB.find(cfb, "Book");
    if (!entry?.content) {
      throw new LedgerFormatError(
        CFB.find(cfb, "Workbook")
          ? "This .xls was saved by a newer Excel (97 or later). Upload the file exactly as the accounting system exports it (Excel 5.0), or save it as .xlsx."
          : "This .xls has no workbook inside.",
      );
    }
    stream = Buffer.from(entry.content as Uint8Array);
  } catch (e) {
    if (e instanceof LedgerFormatError) throw e;
    throw new LedgerFormatError("This .xls file could not be opened.");
  }

  const grid: Grid = new Map();
  let inSheet = false;
  for (let i = 0; i + 4 <= stream.length; ) {
    const type = stream.readUInt16LE(i);
    const len = stream.readUInt16LE(i + 2);
    const body = i + 4;
    if (body + len > stream.length) throw new LedgerFormatError("This .xls file is truncated.");
    i = body + len;
    if (type === BOF) {
      if (len < 4) throw new LedgerFormatError("This .xls file is damaged.");
      if (stream.readUInt16LE(body) !== BIFF5) {
        throw new LedgerFormatError("Only the Excel 5.0 .xls the accounting system exports can be read. Save other .xls files as .xlsx.");
      }
      inSheet = stream.readUInt16LE(body + 2) === WORKSHEET;
      continue;
    }
    if (!inSheet) continue;
    if (type === EOF) return grid; // first worksheet only
    if (type in UNSUPPORTED_CELLS) {
      throw new LedgerFormatError(`This .xls has ${UNSUPPORTED_CELLS[type]} cells, which the accounting system's export does not use. Save it as .xlsx and upload that.`);
    }
    if (type === NUMBER && len >= 14) put(grid, stream.readUInt16LE(body), stream.readUInt16LE(body + 2), stream.readDoubleLE(body + 6));
    if (type === LABEL && len >= 8) {
      const n = stream.readUInt16LE(body + 6);
      if (8 + n > len) throw new LedgerFormatError("This .xls file is damaged.");
      put(grid, stream.readUInt16LE(body), stream.readUInt16LE(body + 2), latin.decode(stream.subarray(body + 8, body + 8 + n)));
    }
  }
  if (!inSheet) throw new LedgerFormatError("This .xls has no worksheet.");
  return grid;
}

async function readXlsx(data: Buffer): Promise<Grid> {
  let wb: ExcelJS.Workbook;
  try {
    wb = await loadValues(data);
  } catch {
    throw new LedgerFormatError("This .xlsx file could not be opened.");
  }
  const ws = wb.worksheets[0];
  if (!ws) throw new LedgerFormatError("This .xlsx has no worksheet.");
  const grid: Grid = new Map();
  ws.eachRow((row, r) =>
    row.eachCell((cell, c) => {
      let v = cell.value;
      if (v && typeof v === "object" && "result" in v) v = v.result as ExcelJS.CellValue;
      if (v && typeof v === "object" && "richText" in v) v = v.richText.map((p) => p.text).join("");
      if (typeof v === "number" || typeof v === "string") put(grid, r - 1, c - 1, v);
    }),
  );
  return grid;
}
