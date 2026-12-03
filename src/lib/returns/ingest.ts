import { createHash, randomUUID } from "node:crypto";
import { parseWorkbook } from "./parse";
import { validateReturn } from "./validate";
import { computeKpis } from "./kpis";
import { crossPeriodIssues, previousMonth, type PreviousReturn } from "./cross-period";
import { authorize, type Actor } from "../auth/roles";
import { personOf, type ReturnRecord, type ReturnStore, type ReturnSummary } from "../store/types";

export class DuplicateUploadError extends Error {
  constructor(public readonly existingId: string, existingVersion: number) {
    super(`This exact file was already uploaded (version ${existingVersion}).`);
    this.name = "DuplicateUploadError";
  }
}

/** Parse, validate and store one uploaded workbook. Each upload for a period becomes a new version. */
export async function ingestWorkbook(file: Buffer, fileName: string, store: ReturnStore, actor: Actor | null): Promise<ReturnRecord> {
  authorize(actor, "upload");
  const fileSha256 = createHash("sha256").update(file).digest("hex");
  const dup = await store.findByHash(fileSha256);
  if (dup) throw new DuplicateUploadError(dup.id, dup.version);

  const parsed = await parseWorkbook(file);
  const validation = validateReturn(parsed);
  const issues = [...validation.issues, ...crossPeriodIssues(parsed, await previousReturn(store, parsed.fcCode, parsed.asAt))];
  const errors = issues.filter((i) => i.severity === "error").length;
  const version = (await store.latestVersion(parsed.fcCode, parsed.asAt)) + 1;

  const record: ReturnRecord = {
    id: randomUUID(),
    fcCode: parsed.fcCode,
    fcName: parsed.fcName,
    asAt: parsed.asAt,
    version,
    status: errors === 0 ? "validated" : "needs-fixes",
    fileName,
    fileSha256,
    uploadedAt: new Date().toISOString(),
    submittedAt: null,
    uploadedBy: personOf(actor),
    submittedBy: null,
    counts: { errors, warnings: issues.length - errors },
    issues,
    kpis: computeKpis(parsed),
    parsed,
  };
  await store.insert(record, file);
  return record;
}

/** Last month's return for the same company: the submitted version if there is one, else the latest version. */
async function previousReturn(store: ReturnStore, fcCode: string, asAt: string): Promise<PreviousReturn | null> {
  const month = previousMonth(asAt);
  const candidates = (await store.list()).filter((r) => r.fcCode === fcCode && r.asAt.startsWith(month));
  const pick = candidates.find((r) => r.status === "submitted") ?? candidates.sort((a, b) => b.version - a.version)[0];
  const rec = pick && (await store.get(pick.id));
  return rec ? { asAt: rec.asAt, version: rec.version, parsed: rec.parsed } : null;
}

/** Record that a version was filed with CBN. Approvers only; refuses a return with validation errors. */
export async function submitReturn(id: string, store: ReturnStore, actor: Actor | null): Promise<ReturnSummary> {
  authorize(actor, "submit");
  return store.markSubmitted(id, actor);
}
