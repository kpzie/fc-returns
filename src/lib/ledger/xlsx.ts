import ExcelJS from "exceljs";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";

const NOTE_LINK = /<Relationship\b[^>]*relationships\/(comments|vmlDrawing)"[^>]*\/>/g;

/**
 * Opens an .xlsx for its cell values only. Cell comments are removed first: exceljs cannot follow comment
 * links written as absolute part names ("/xl/comments/comment1.xml"), which openpyxl and other tools use.
 */
export async function loadValues(data: Buffer): Promise<ExcelJS.Workbook> {
  const files = unzipSync(data);
  for (const name of Object.keys(files)) {
    if (/^xl\/worksheets\/_rels\/[^/]+\.rels$/.test(name)) {
      files[name] = strToU8(strFromU8(files[name]).replace(NOTE_LINK, ""));
    } else if (/^xl\/worksheets\/[^/]+\.xml$/.test(name)) {
      files[name] = strToU8(strFromU8(files[name]).replace(/<legacyDrawing\b[^>]*\/>/g, ""));
    }
  }
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(Buffer.from(zipSync(files)) as unknown as ArrayBuffer);
  return wb;
}
