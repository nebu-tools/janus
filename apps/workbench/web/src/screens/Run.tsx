// One run: its documents by its fields. A cell opens the document at the page and box the
// value was read from.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { api, message } from "../api/client.ts";
import type { FieldOut, RunDocument, RunOut } from "../api/client.ts";
import { useAnnounce } from "../lib/announce.tsx";
import { fieldLabel, groupFields } from "../lib/fields.ts";
import { formatSeconds } from "../lib/format.ts";
import { useLiveRun } from "../lib/liveRun.ts";
import {
  countsSaid,
  dealtWith,
  documentState,
  fieldOf,
  going,
  runState,
  short,
  specNamed,
  startedAt,
  STATUSES,
  withCells,
} from "../lib/runs.ts";
import { useShortcuts } from "../lib/shortcuts.tsx";
import { Failure, Old } from "../ui/Failure.tsx";
import { Link, useNav } from "../ui/nav.tsx";
import type { PageScrollerHandle } from "../ui/PageScroller.tsx";
import type { PageBox } from "../ui/PageView.tsx";
import { DocumentPages } from "./DocumentPages.tsx";
import { FieldItem, MARK, shownValue, TONE, TONE_COLOR } from "./Fields.tsx";

interface Props {
  run: string;
  /** The cell that is open: a document and a field of it, or a cell of its records. */
  document?: string | undefined;
  field?: string | undefined;
}

const NONE: readonly FieldOut[] = [];

/** Hand a file the server made to the browser, to be saved under its name. */
function save(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const link = window.document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function Run({ run: id, document, field }: Props) {
  const announce = useAnnounce();
  const { go, replace } = useNav();
  const loaded = useLiveRun<string, RunOut>(
    id,
    () => ({ delay: 0, run: (run, signal) => api.run(run, signal) }),
    [],
  );
  const out = loaded.shown?.input === id ? loaded.shown.output : null;
  const row = out?.run ?? null;
  const [asking, setAsking] = useState(false);
  // Why the last stop, removal or export failed.
  const [failed, setFailed] = useState<string | null>(null);
  const [exported, setExported] = useState("");
  const pages = useRef<Pick<PageScrollerHandle, "step">>(null);
  const table = useRef<HTMLTableElement>(null);

  // The run is asked for again while it is going, and not after a failure.
  const busy = row !== null && going(row);
  const { again, pending, error } = loaded;
  useEffect(() => {
    if (!busy || error !== null || pending) return;
    const timer = setTimeout(again, 600);
    return () => clearTimeout(timer);
  }, [busy, error, pending, again]);

  // The end of the run is said once.
  const wasBusy = useRef(false);
  useEffect(() => {
    if (row === null) return;
    if (wasBusy.current && !busy) {
      const how = row.status === "stopped" ? runState(row) : "The run ended";
      announce(`${how}: ${countsSaid(row.counts) || "nothing was read"}`);
    }
    wasBusy.current = busy;
  }, [row, busy, announce]);

  const results = out?.results;
  const open = document && field ? { document, field } : null;
  const openDocument = row?.documents.find((d) => d.id === open?.document) ?? null;
  const read = (open && results?.[open.document]) || NONE;
  // The field of the spec the open cell belongs to, with the cells of its records.
  const openPath = open?.field;
  const group = useMemo(
    () => (openPath ? (groupFields(withCells(read, fieldOf(openPath)))[0] ?? null) : null),
    [read, openPath],
  );
  const openField = read.find((f) => f.path === open?.field) ?? null;

  const select = useCallback(
    (doc: RunDocument, path: string, value: FieldOut | undefined) => {
      replace({ screen: "run", run: id, document: doc.id, field: path });
      if (value) {
        const page = value.page ? `, page ${value.page}` : "";
        announce(`${doc.name}, ${fieldLabel(value, shownValue(value))}${page}`);
      }
    },
    [id, replace, announce],
  );

  const boxes = useCallback(
    (page: number): PageBox[] => {
      if (!openField) return [];
      const list: PageBox[] = [];
      const color = TONE_COLOR[TONE[openField.status]];
      const label = `Field ${fieldLabel(openField, shownValue(openField))}`;
      for (const box of openField.boxes ?? []) {
        if (box.page === page)
          list.push({ id: openField.path, ...box, color, label, look: "strong", selected: true });
      }
      for (const candidate of openField.candidates ?? []) {
        for (const box of candidate.boxes) {
          if (box.page !== page) continue;
          list.push({
            id: openField.path,
            ...box,
            color: TONE_COLOR.warn,
            label: `Field ${openField.path}, one of the places: ${candidate.printed}`,
            look: "wash",
          });
        }
      }
      return list;
    },
    [openField],
  );
  const target = openField?.boxes?.[0] ?? openField?.candidates?.[0]?.boxes[0] ?? null;

  const stop = async () => {
    setFailed(null);
    try {
      await api.stopRun(id);
      again();
    } catch (e) {
      setFailed(`The run was not stopped: ${message(e)}`);
    }
  };
  const remove = async () => {
    setFailed(null);
    try {
      await api.deleteRun(id);
      go({ screen: "runs" });
    } catch (e) {
      setFailed(`The run was not removed: ${message(e)}`);
    }
  };
  const exportAs = async (format: "csv" | "json") => {
    setFailed(null);
    setExported("");
    try {
      const file = await api.exportRun(id, format);
      save(file.blob, file.name);
      setExported(`Saved as ${file.name}`);
      announce(`The run was exported as ${file.name}`);
    } catch (e) {
      setFailed(`The run was not exported: ${message(e)}`);
    }
  };

  // The cells that are not extracted, in the order of the table, for the two shortcuts.
  const step = (delta: 1 | -1) => {
    if (!row || !results) return;
    const cells = row.documents.flatMap((doc) =>
      (out?.fields ?? []).flatMap((path) => {
        const value = results[doc.id]?.find((f) => f.path === path);
        return value && value.status !== "extracted" ? [{ doc, path, value }] : [];
      }),
    );
    if (cells.length === 0) {
      announce("Every field is extracted");
      return;
    }
    const at = cells.findIndex(
      (c) => c.doc.id === open?.document && c.path === fieldOf(open.field),
    );
    const next =
      cells[(at < 0 ? (delta > 0 ? 0 : -1) : at + delta + cells.length) % cells.length] ??
      cells.at(-1)!;
    select(next.doc, next.path, next.value);
    table.current
      ?.querySelector<HTMLElement>(`[data-cell="${CSS.escape(`${next.doc.id}:${next.path}`)}"]`)
      ?.focus();
  };

  useShortcuts([
    { key: "n", does: "Next field that is not extracted", run: () => step(1) },
    { key: "p", does: "Previous field that is not extracted", run: () => step(-1) },
    { key: "]", does: "Next page", run: () => pages.current?.step(1) },
    { key: "[", does: "Previous page", run: () => pages.current?.step(-1) },
  ]);

  if (row === null || out === null) {
    return (
      <div className="empty">
        <h1>Run</h1>
        {error !== null ? (
          <Failure
            what="The run could not be loaded"
            why={error.message}
            again={again}
            testId="run-load-failure"
          />
        ) : (
          <p>Opening the run.</p>
        )}
        <p>
          <Link to={{ screen: "runs" }}>Go to the runs</Link>
        </p>
      </div>
    );
  }

  const stale = loaded.stale && error !== null;
  return (
    <div className="run">
      <section className="run-main" aria-label="The run">
        <div className="run-head">
          <h1>
            {specNamed(row)} <span className="quiet">on {startedAt(row)}</span>
          </h1>
          <p className="run-facts">
            <span className="state" data-tone={row.status === "done" ? "good" : undefined}>
              {runState(row)}
            </span>
            <span className="counts">
              {STATUSES.filter((status) => (row.counts?.[status] ?? 0) > 0).map((status) => (
                <span key={status} className="tag" data-tone={TONE[status]}>
                  {row.counts?.[status]} {status}
                </span>
              ))}
            </span>
            <span className="quiet">
              {formatSeconds(row.seconds ?? 0)} of extraction, spec{" "}
              <code title={row.spec}>{short(row.spec)}</code>
            </span>
          </p>
          {busy ? (
            <progress
              className="run-progress"
              max={row.documents.length}
              value={dealtWith(row)}
              aria-label="Documents read"
            />
          ) : null}
          <div className="run-tools">
            {busy ? (
              <button type="button" className="button" onClick={() => void stop()}>
                Stop the run
              </button>
            ) : null}
            <button type="button" className="button" onClick={() => void exportAs("csv")}>
              Export CSV
            </button>
            <button type="button" className="button" onClick={() => void exportAs("json")}>
              Export JSON
            </button>
            {asking ? (
              <>
                <span className="quiet">Remove this run and what it read?</span>
                <button
                  key="yes"
                  type="button"
                  className="button"
                  autoFocus
                  onClick={() => void remove()}
                >
                  Remove
                </button>
                <button
                  key="keep"
                  type="button"
                  className="button"
                  onClick={() => setAsking(false)}
                >
                  Keep
                </button>
              </>
            ) : (
              <button key="remove" type="button" className="button" onClick={() => setAsking(true)}>
                Remove the run
              </button>
            )}
            {exported !== "" ? <span className="quiet">{exported}</span> : null}
          </div>
          {failed !== null ? (
            <p className="notice failure" role="alert" data-testid="run-action-failure">
              {failed}
            </p>
          ) : null}
          {error !== null ? (
            <Failure
              what="The run could not be loaded again"
              why={error.message}
              again={again}
              testId="run-load-failure"
            />
          ) : null}
          {stale ? <Old testId="old-run">This table is from before the failure.</Old> : null}
        </div>

        <div className="grid-wrap" tabIndex={0} role="group" aria-label="Documents by fields">
          <table className="grid" ref={table} data-stale={stale}>
            <caption className="visually-hidden">
              Each document of the run with the value of each field
            </caption>
            <thead>
              <tr>
                <th scope="col">Document</th>
                <th scope="col">Read</th>
                {out.fields.map((path) => (
                  <th key={path} scope="col">
                    {path}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {row.documents.map((doc) => {
                const values = results?.[doc.id] ?? NONE;
                return (
                  <tr key={doc.id} data-status={doc.status ?? "waiting"}>
                    <th scope="row">
                      <span className="docname">{doc.name}</span>
                    </th>
                    <td
                      className="grid-state"
                      data-tone={doc.status === "failed" ? "bad" : undefined}
                    >
                      {documentState(row, doc)}
                      {doc.status === "done" && typeof doc.seconds === "number" ? (
                        <span className="quiet"> in {formatSeconds(doc.seconds)}</span>
                      ) : null}
                    </td>
                    {out.fields.map((path) => {
                      const value = values.find((f) => f.path === path);
                      const here = open?.document === doc.id && fieldOf(open.field) === path;
                      return (
                        <td key={path}>
                          {value ? (
                            <button
                              type="button"
                              className="cellbutton"
                              data-cell={`${doc.id}:${path}`}
                              data-tone={TONE[value.status]}
                              aria-pressed={here}
                              aria-label={`${doc.name}, ${path}: ${shownValue(value) || "no value"}, ${value.status}`}
                              title={
                                value.status === "extracted"
                                  ? undefined
                                  : value.message || value.status
                              }
                              onClick={() => select(doc, path, value)}
                            >
                              {MARK[TONE[value.status]] !== "" ? (
                                <span className="cellmark" aria-hidden="true">
                                  {MARK[TONE[value.status]]}
                                </span>
                              ) : null}
                              {shownValue(value) || value.status}
                            </button>
                          ) : null}
                        </td>
                      );
                    })}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        {group && openDocument ? (
          <section className="run-detail" aria-label="The open field">
            <h2>
              {group.field.path} <span className="quiet">in {openDocument.name}</span>
            </h2>
            <ul className="fields">
              <FieldItem
                group={group}
                selected={open?.field ?? null}
                onSelect={(path) =>
                  select(
                    openDocument,
                    path,
                    read.find((f) => f.path === path),
                  )
                }
              />
            </ul>
          </section>
        ) : null}

        <details className="run-spec">
          <summary>The spec as it was run</summary>
          <pre>{out.spec_text}</pre>
        </details>
      </section>

      <DocumentPages
        ref={pages}
        document={openDocument?.id ?? null}
        name={openDocument?.name ?? ""}
        boxes={boxes}
        target={target}
        hint="Choose a cell of the table to see the page and the box its value was read from."
      />
    </div>
  );
}
