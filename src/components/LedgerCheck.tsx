"use client";

import { useState } from "react";
import type { LedgerCheckResult } from "@/lib/ledger";
import IssuesTable from "./IssuesTable";

const money = (n: number) => n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** Upload the ledger reports + mapping workbook and compare them with this return's MFCR300 / MFCR1000. */
export default function LedgerCheck({ id }: { id: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<LedgerCheckResult | null>(null);
  const [onlyDiffs, setOnlyDiffs] = useState(true);

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      const res = await fetch(`/api/returns/${id}/ledger-check`, { method: "POST", body: new FormData(e.currentTarget) });
      const json = await res.json();
      if (res.ok) setResult(json);
      else setError(json.error ?? "Cross-check failed.");
    } catch {
      setError("Could not reach the server.");
    } finally {
      setBusy(false);
    }
  }

  const lines = result?.lines.filter((l) => !onlyDiffs || l.difference !== 0) ?? [];
  const diffCount = result?.lines.filter((l) => l.difference !== 0).length ?? 0;
  const blocking = result?.issues.filter((i) => i.severity === "error").length ?? 0;

  return (
    <section className="card">
      <h2>Cross-check against the ledger</h2>
      <p className="muted small" style={{ marginTop: 0 }}>
        Compares MFCR300 (balances) and MFCR1000 (month and year to date) with the Balance Sheet and Income Statement exported from
        the accounting system, using the finance team&apos;s mapping workbook. The files are read once and not stored. This does not
        change the return&apos;s validation status. Amounts are compared as reported, with no unit conversion.
      </p>
      <form onSubmit={submit} className="row" style={{ alignItems: "end", flexWrap: "wrap", gap: 16 }}>
        <label className="small">
          Ledger reports (Balance Sheet and Income Statement, .xls)
          <br />
          <input type="file" name="reports" accept=".xls,.xlsx" multiple required disabled={busy} />
        </label>
        <label className="small">
          Mapping workbook (.xlsx)
          <br />
          <input type="file" name="mapping" accept=".xlsx" required disabled={busy} />
        </label>
        <button className="btn primary" type="submit" disabled={busy}>
          {busy ? "Comparing…" : "Compare"}
        </button>
      </form>

      {error && (
        <p className="alert error" role="alert">
          {error}
        </p>
      )}

      {result && (
        <>
          <p className={`alert ${blocking ? "error" : diffCount ? "warning" : "info"}`} role="status">
            Ledger: {result.ledger.company}, as at {result.ledger.asAt} (accounting period {result.ledger.period}).{" "}
            {blocking
              ? `${blocking} problem(s) make the comparison incomplete; see below.`
              : diffCount
                ? `${diffCount} of ${result.lines.length} compared figures differ from the ledger.`
                : `All ${result.lines.length} compared figures match the ledger.`}{" "}
            Mapping: {result.mappingConfirmed.confirmed} of {result.mappingConfirmed.total} accounts have a confirmed code; the rest use
            the draft proposal.
          </p>

          <div className="filters" role="group" aria-label="Filter lines">
            <button type="button" className="chip" aria-pressed={onlyDiffs} onClick={() => setOnlyDiffs(true)}>
              Differences ({diffCount})
            </button>
            <button type="button" className="chip" aria-pressed={!onlyDiffs} onClick={() => setOnlyDiffs(false)}>
              All lines ({result.lines.length})
            </button>
          </div>
          {lines.length > 0 && (
            <table>
              <thead>
                <tr>
                  <th>Status</th>
                  <th>Sheet</th>
                  <th>Line</th>
                  <th>Column</th>
                  <th className="num">Return</th>
                  <th className="num">Ledger</th>
                  <th className="num">Difference</th>
                  <th>Ledger accounts</th>
                </tr>
              </thead>
              <tbody>
                {lines.map((l) => (
                  <tr key={`${l.sheet}-${l.code}-${l.column}`}>
                    <td>
                      <span className={`badge ${l.difference ? "warning" : "match"}`}>{l.difference ? "Differs" : "Matches"}</span>
                    </td>
                    <td className="mono small">
                      {l.sheet}
                      {l.row && ` · row ${l.row}`}
                    </td>
                    <td className="small">
                      <span className="mono">{l.code}</span> {l.description}
                    </td>
                    <td className="mono small">{l.column}</td>
                    <td className="num">{money(l.returnAmount)}</td>
                    <td className="num">{money(l.ledgerAmount)}</td>
                    <td className="num">{l.difference ? money(l.difference) : "—"}</td>
                    <td className="small">{l.accounts.join("; ")}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <IssuesTable
            issues={result.issues}
            title="Cross-check findings"
            emptyMessage="Every ledger account is mapped, both reports add up, the dates match and every compared line agrees."
          />
        </>
      )}
    </section>
  );
}
