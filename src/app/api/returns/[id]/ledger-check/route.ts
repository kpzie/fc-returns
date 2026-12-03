import { NextResponse } from "next/server";
import { getStore } from "@/lib/store";
import { authErrorResponse, requireActor } from "@/lib/auth/guard";
import { checkAgainstLedger, LedgerFormatError } from "@/lib/ledger";

export const runtime = "nodejs";
const MAX_BYTES = 5 * 1024 * 1024;

/**
 * Cross-checks the return's MFCR300 / MFCR1000 against the ledger reports and mapping workbook in the form
 * (fields "reports" x2 and "mapping"). The files are read in memory only: nothing is stored or logged.
 */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  let actor;
  try {
    actor = await requireActor("view");
  } catch (e) {
    return authErrorResponse(e) ?? NextResponse.json({ error: "Cross-check failed." }, { status: 500 });
  }

  const rec = await (await getStore()).get(id);
  if (!rec) return NextResponse.json({ error: "Return not found." }, { status: 404 });

  const form = await req.formData();
  const reports = form.getAll("reports").filter((f): f is File => f instanceof File && f.size > 0);
  const mapping = form.get("mapping");
  if (reports.length !== 2 || !(mapping instanceof File) || mapping.size === 0) {
    return NextResponse.json({ error: "Attach the ledger Balance Sheet, the ledger Income Statement and the mapping workbook." }, { status: 400 });
  }
  if ([...reports, mapping].some((f) => f.size > MAX_BYTES)) {
    return NextResponse.json({ error: "Each file must be under 5 MB." }, { status: 413 });
  }

  try {
    const bytes = async (f: File) => Buffer.from(await f.arrayBuffer());
    const result = await checkAgainstLedger(rec.parsed, { reports: await Promise.all(reports.map(bytes)), mapping: await bytes(mapping) }, actor);
    return NextResponse.json(result);
  } catch (e) {
    const auth = authErrorResponse(e);
    if (auth) return auth;
    if (e instanceof LedgerFormatError) return NextResponse.json({ error: e.message }, { status: 422 });
    throw e;
  }
}
