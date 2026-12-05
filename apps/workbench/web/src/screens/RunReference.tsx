// Reference data and rules comparison for a run. Shows each check of `janus_pdf.compare`
// with clickable anchors that open the document page at the check's boxes.
import { useRef, useState } from "react";
import type { ChangeEvent } from "react";

import { api, message } from "../api/client.ts";
import type { CheckOut, DocumentChecks, RunDocument, RunReferenceOut } from "../api/client.ts";
import { useAnnounce } from "../lib/announce.tsx";
import { formatValue } from "../lib/format.ts";
import { Failure, Old } from "../ui/Failure.tsx";
import { SideScroll } from "../ui/SideScroll.tsx";
import { MARK } from "./Fields.tsx";

export const CHECK_TONE: Record<CheckOut["status"], "good" | "warn" | "bad"> = {
  match: "good",
  not_extracted: "warn",
  mismatch: "bad",
};

const CHECK_ORDER: readonly CheckOut["status"][] = ["match", "mismatch", "not_extracted"];

export function checkSummary(counts: Readonly<Record<string, number>>): string {
  const parts = CHECK_ORDER.filter((s) => (counts[s] ?? 0) > 0).map((s) => `${counts[s]} ${s}`);
  return parts.join(", ");
}

function save(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const link = window.document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

interface Props {
  run: string;
  documents: readonly RunDocument[];
  reference: RunReferenceOut | null;
  loading: boolean;
  error: Error | null;
  stale: boolean;
  again: () => void;
  onUpdated: (next: RunReferenceOut) => void;
  open: { document: string; field: string } | null;
  onSelect: (doc: DocumentChecks, check: CheckOut) => void;
  tableRef: React.RefObject<HTMLTableElement | null>;
}

export function RunReference({
  run,
  documents,
  reference,
  loading,
  error,
  stale,
  again,
  onUpdated,
  open,
  onSelect,
  tableRef,
}: Props) {
  const announce = useAnnounce();
  const [editing, setEditing] = useState(false);
  const [targetDoc, setTargetDoc] = useState<string>("");
  const effectiveTarget = documents.length === 1 ? (documents[0]?.id ?? "") : targetDoc;
  const [refText, setRefText] = useState("");
  const [rulesDraft, setRulesDraft] = useState<string | null>(null);
  const rulesText = rulesDraft ?? reference?.rules_text ?? "";
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [onlyDiff, setOnlyDiff] = useState(false);
  const [askingClear, setAskingClear] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [exported, setExported] = useState("");
  const refFile = useRef<HTMLInputElement>(null);
  const rulesFile = useRef<HTMLInputElement>(null);

  const showForm = editing || (reference !== null && !reference.has_reference);

  const loadFile = async (event: ChangeEvent<HTMLInputElement>, setter: (text: string) => void) => {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = "";
    if (!file) return;
    try {
      setter(await file.text());
      setSaveError(null);
    } catch (e) {
      setSaveError(`The file could not be read: ${message(e)}`);
    }
  };

  const submit = async () => {
    setSaveError(null);
    const trimmedRef = refText.trim();
    const hasRef = trimmedRef !== "";
    const rulesChanged = rulesText !== (reference?.rules_text ?? "");
    if (!hasRef && !rulesChanged) {
      setSaveError("Paste or choose reference data, or change the rules.");
      return;
    }
    setSaving(true);
    try {
      const next = await api.setRunReference(run, {
        ...(hasRef ? { reference: refText, document: effectiveTarget || null } : {}),
        ...(rulesChanged || hasRef ? { rules: rulesText } : {}),
      });
      onUpdated(next);
      setEditing(false);
      setRefText("");
      setRulesDraft(null);
      const said = checkSummary(next.counts);
      announce(said ? `Compared with reference: ${said}` : "Reference data saved");
    } catch (e) {
      setSaveError(message(e));
    } finally {
      setSaving(false);
    }
  };

  const clearAll = async () => {
    setActionError(null);
    try {
      await api.deleteRunReference(run);
      setAskingClear(false);
      setEditing(false);
      setRefText("");
      setRulesDraft(null);
      again();
      announce("Reference data cleared");
    } catch (e) {
      setActionError(`Reference data was not cleared: ${message(e)}`);
    }
  };

  const exportChecks = async (format: "csv" | "json") => {
    setActionError(null);
    setExported("");
    try {
      const file = await api.exportRunReference(run, format);
      save(file.blob, file.name);
      setExported(`Saved as ${file.name}`);
      announce(`Reference checks exported as ${file.name}`);
    } catch (e) {
      setActionError(`Checks were not exported: ${message(e)}`);
    }
  };

  const docsWithRef = (reference?.documents ?? []).filter((d) => d.has_reference);
  const multiDoc = docsWithRef.length > 1;
  const rows = docsWithRef.flatMap((doc) =>
    doc.checks
      .filter((check) => !onlyDiff || check.status !== "match")
      .map((check) => ({ doc, check })),
  );
  const waitingDocs = docsWithRef.filter((d) => d.status !== "done");

  return (
    <section className="ref-panel" aria-label="Reference comparison">
      {error !== null ? (
        <Failure
          what="The reference checks could not be loaded"
          why={error.message}
          again={again}
          testId="reference-load-failure"
        />
      ) : null}
      {stale && error !== null ? (
        <Old testId="old-reference">These checks are from before the failure.</Old>
      ) : null}
      {reference === null && loading ? (
        <p className="quiet">Loading reference comparison.</p>
      ) : null}

      {reference !== null && reference.has_reference ? (
        <div className="ref-bar">
          <div className="ref-summary">
            <span className="counts">
              {CHECK_ORDER.filter((s) => (reference.counts[s] ?? 0) > 0).map((s) => (
                <span key={s} className="tag" data-tone={CHECK_TONE[s]}>
                  {reference.counts[s]} {s}
                </span>
              ))}
              {Object.values(reference.counts).every((n) => n === 0) ? (
                <span className="quiet">No checks yet</span>
              ) : null}
            </span>
          </div>
          <div className="run-tools">
            <label className="layer">
              <input
                type="checkbox"
                checked={onlyDiff}
                onChange={(event) => setOnlyDiff(event.currentTarget.checked)}
              />
              Mismatches and missing only
            </label>
            <button
              type="button"
              className="button"
              onClick={() => {
                setEditing((now) => !now);
                setSaveError(null);
              }}
            >
              {editing ? "Close form" : "Add or edit reference"}
            </button>
            <button type="button" className="button" onClick={() => void exportChecks("csv")}>
              Export checks CSV
            </button>
            <button type="button" className="button" onClick={() => void exportChecks("json")}>
              Export checks JSON
            </button>
            {askingClear ? (
              <>
                <span className="quiet">Clear all reference data?</span>
                <button type="button" className="button" autoFocus onClick={() => void clearAll()}>
                  Clear
                </button>
                <button type="button" className="button" onClick={() => setAskingClear(false)}>
                  Keep
                </button>
              </>
            ) : (
              <button type="button" className="button" onClick={() => setAskingClear(true)}>
                Clear reference
              </button>
            )}
            {exported !== "" ? <span className="quiet">{exported}</span> : null}
          </div>
          {actionError !== null ? (
            <p className="notice failure" role="alert" data-testid="reference-action-failure">
              {actionError}
            </p>
          ) : null}
        </div>
      ) : null}

      {showForm ? (
        <div className="ref-form" data-testid="reference-form">
          <p className="quiet">
            Upload or paste expected values as YAML or JSON, shaped like the extraction output.
            Optional rules set <code>tolerance</code>, <code>relative</code> or{" "}
            <code>casefold</code> by path pattern.
          </p>
          {documents.length > 1 ? (
            <div className="ref-field">
              <label htmlFor="ref-doc-select">Document</label>
              <select
                id="ref-doc-select"
                className="select"
                value={targetDoc}
                onChange={(event) => setTargetDoc(event.currentTarget.value)}
              >
                <option value="">All documents (keyed by name or hash)</option>
                {documents.map((doc) => (
                  <option key={doc.id} value={doc.id}>
                    {doc.name}
                  </option>
                ))}
              </select>
            </div>
          ) : null}
          <div className="ref-field">
            <div className="ref-field-head">
              <label htmlFor="ref-data-input">Reference data (JSON or YAML)</label>
              <input
                ref={refFile}
                type="file"
                accept=".json,.yaml,.yml,application/json,text/yaml"
                hidden
                onChange={(event) => void loadFile(event, setRefText)}
              />
              <button type="button" className="button" onClick={() => refFile.current?.click()}>
                Choose file
              </button>
            </div>
            <textarea
              id="ref-data-input"
              className="ref-textarea"
              rows={7}
              spellCheck={false}
              placeholder={
                '{\n  "number": "LC-2026-0318",\n  "total": { "amount": "391.20", "currency": "GBP" }\n}'
              }
              value={refText}
              onChange={(event) => setRefText(event.currentTarget.value)}
            />
          </div>
          <div className="ref-field">
            <div className="ref-field-head">
              <label htmlFor="ref-rules-input">Rules (optional, YAML or JSON)</label>
              <input
                ref={rulesFile}
                type="file"
                accept=".json,.yaml,.yml,application/json,text/yaml"
                hidden
                onChange={(event) => void loadFile(event, setRulesDraft)}
              />
              <button type="button" className="button" onClick={() => rulesFile.current?.click()}>
                Choose rules file
              </button>
            </div>
            <textarea
              id="ref-rules-input"
              className="ref-textarea"
              rows={3}
              spellCheck={false}
              placeholder={"*/amount: { tolerance: 0.01 }\ncustomer: { casefold: true }"}
              value={rulesText}
              onChange={(event) => setRulesDraft(event.currentTarget.value)}
            />
          </div>
          {saveError !== null ? (
            <p className="notice failure" role="alert" data-testid="reference-save-failure">
              {saveError}
            </p>
          ) : null}
          <div className="ref-form-foot">
            <button
              type="button"
              className="button primary"
              disabled={saving}
              onClick={() => void submit()}
            >
              {saving ? "Comparing" : "Compare with reference"}
            </button>
            {editing ? (
              <button
                type="button"
                className="button"
                onClick={() => {
                  setEditing(false);
                  setSaveError(null);
                }}
              >
                Cancel
              </button>
            ) : null}
          </div>
        </div>
      ) : null}

      {waitingDocs.length > 0 ? (
        <p className="quiet ref-waiting">
          Waiting for extraction on {waitingDocs.map((d) => d.name).join(", ")}.
        </p>
      ) : null}

      {reference !== null && reference.has_reference ? (
        rows.length > 0 ? (
          <SideScroll className="grid-wrap" tabIndex={0} role="group" aria-label="Reference checks">
            <table className="grid ref-table" ref={tableRef} data-stale={stale}>
              <caption className="visually-hidden">
                Each reference leaf compared with the extracted value
              </caption>
              <thead>
                <tr>
                  <th scope="col" className="stay">
                    Path
                  </th>
                  {multiDoc ? <th scope="col">Document</th> : null}
                  <th scope="col">Status</th>
                  <th scope="col">Expected</th>
                  <th scope="col">Extracted</th>
                  <th scope="col">Message</th>
                </tr>
              </thead>
              <tbody>
                {rows.map(({ doc, check }) => {
                  const tone = CHECK_TONE[check.status];
                  const here = open?.document === doc.id && open.field === check.path;
                  const exp = formatValue(check.expected);
                  const act = formatValue(check.actual);
                  return (
                    <tr key={`${doc.id}:${check.path}`}>
                      <th scope="row" className="stay">
                        <button
                          type="button"
                          className="cellbutton"
                          data-cell={`${doc.id}:${check.path}`}
                          data-tone={tone}
                          aria-pressed={here}
                          aria-label={`${doc.name}, ${check.path}: ${check.status}, expected ${exp || "nothing"}, extracted ${act || "nothing"}${check.page ? `, page ${check.page}` : ""}`}
                          onClick={() => onSelect(doc, check)}
                        >
                          {MARK[tone] !== "" ? (
                            <span className="cellmark" aria-hidden="true">
                              {MARK[tone]}
                            </span>
                          ) : null}
                          <code>{check.path}</code>
                        </button>
                      </th>
                      {multiDoc ? <td>{doc.name}</td> : null}
                      <td>
                        <span className="tag" data-tone={tone}>
                          {check.status}
                        </span>
                      </td>
                      <td className="ref-val">{exp}</td>
                      <td className="ref-val">{act}</td>
                      <td className="quiet">{check.message}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </SideScroll>
        ) : (
          <p className="quiet ref-waiting">
            {onlyDiff ? "Every check matches." : "No checks for the finished documents yet."}
          </p>
        )
      ) : null}
    </section>
  );
}
