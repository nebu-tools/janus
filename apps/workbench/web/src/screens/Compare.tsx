// Two runs side by side: the fields both have, on the documents both read. A cell that differs
// says how: in status, in value, or only in the place the value was read from.
import { useCallback, useEffect, useRef } from "react";

import { api } from "../api/client.ts";
import type {
  ComparedCell,
  ComparedDocument,
  CompareOut,
  FieldOut,
  RunRow,
} from "../api/client.ts";
import { useAnnounce } from "../lib/announce.tsx";
import { useLiveRun } from "../lib/liveRun.ts";
import { specNamed, startedAt } from "../lib/runs.ts";
import { useShortcuts } from "../lib/shortcuts.tsx";
import { Failure, Old } from "../ui/Failure.tsx";
import { Link, useNav } from "../ui/nav.tsx";
import type { PageBox } from "../ui/PageView.tsx";
import { SideScroll } from "../ui/SideScroll.tsx";
import { DocumentPages, pagesBelow } from "./DocumentPages.tsx";
import type { DocumentPagesHandle } from "./DocumentPages.tsx";
import { shownValue, TONE } from "./Fields.tsx";

interface Props {
  a: string;
  b: string;
  changed: boolean;
  document?: string | undefined;
  field?: string | undefined;
}

type Change = ComparedCell["change"];

// What a change is called in a cell, and what it is in a sentence.
const SAID: Record<Change, { tag: string; long: string }> = {
  same: { tag: "same", long: "the same" },
  value: { tag: "value", long: "another value" },
  status: { tag: "status", long: "another status" },
  place: { tag: "place", long: "the same value, read from another place" },
};
const ORDER: readonly Change[] = ["status", "value", "place", "same"];

const cellsSaid = (n: number) => `${n} ${n === 1 ? "cell" : "cells"}`;

/** The counts in one sentence, the differences first. */
export function summary(counts: CompareOut["counts"]): string {
  const of = (change: Change) => counts[change] ?? 0;
  const differ = of("status") + of("value") + of("place");
  if (differ === 0) {
    return of("same") === 1 ? "The one cell is the same." : `All ${of("same")} cells are the same.`;
  }
  const parts = [
    of("value") > 0 ? `${of("value")} in value` : "",
    of("status") > 0 ? `${of("status")} in status` : "",
    of("place") > 0 ? `${of("place")} only in place` : "",
  ].filter((part) => part !== "");
  return `${cellsSaid(differ)} ${differ === 1 ? "differs" : "differ"}: ${parts.join(", ")}. ${of("same")} the same.`;
}

const reading = (field: FieldOut) => `${shownValue(field) || "no value"}, ${field.status}`;

const COLOR_A = "var(--page-cells)";
const COLOR_B = "var(--page-hits)";

export function Compare({ a, b, changed, document, field }: Props) {
  const announce = useAnnounce();
  const { replace } = useNav();
  const pair = `${a}/${b}`;
  const loaded = useLiveRun<string, CompareOut>(
    pair,
    () => ({ delay: 0, run: (_, signal) => api.compare(a, b, signal) }),
    [a, b],
  );
  const out = loaded.shown?.input === pair ? loaded.shown.output : null;
  const pages = useRef<DocumentPagesHandle>(null);
  const table = useRef<HTMLTableElement>(null);

  // What the comparison found is said once, when it is there.
  const answer = loaded.answer;
  useEffect(() => {
    if (answer) announce(summary(answer.counts));
  }, [answer, announce]);

  const openDocument = out?.documents.find((d) => d.id === document) ?? null;
  const openCell = openDocument?.cells.find((c) => c.path === field) ?? null;

  const here = useCallback(
    (next: { changed?: boolean; document?: string; field?: string }) =>
      replace({
        screen: "compare",
        a,
        b,
        ...((next.changed ?? changed) ? { changed: true } : {}),
        ...(next.document && next.field ? { document: next.document, field: next.field } : {}),
      }),
    [a, b, changed, replace],
  );

  const select = useCallback(
    (doc: ComparedDocument, cell: ComparedCell) => {
      here({ document: doc.id, field: cell.path });
      // In a narrow window the pages lie under the table: the view and the keyboard go there.
      const box = cell.a.boxes?.[0] ?? cell.b.boxes?.[0];
      if (box && pagesBelow()) pages.current?.reveal(box);
      announce(
        cell.change === "same"
          ? `${doc.name}, ${cell.path}: ${reading(cell.a)}, the same in both runs`
          : `${doc.name}, ${cell.path}: ${SAID[cell.change].long}. Run A: ${reading(cell.a)}. Run B: ${reading(cell.b)}`,
      );
    },
    [here, announce],
  );

  const boxes = useCallback(
    (page: number): PageBox[] => {
      if (!openCell) return [];
      const list: PageBox[] = [];
      // Run A has a single border and its letter at the left corner. Run B has a double border
      // and its letter at the right, so the two can be told apart where they lie on each other.
      for (const box of openCell.a.boxes ?? []) {
        if (box.page !== page) continue;
        list.push({
          id: "a",
          ...box,
          color: COLOR_A,
          label: `Run A, ${openCell.path}: ${reading(openCell.a)}`,
          look: "strong",
          tag: { text: "A", at: "left" },
        });
      }
      for (const box of openCell.b.boxes ?? []) {
        if (box.page !== page) continue;
        list.push({
          id: "b",
          ...box,
          color: COLOR_B,
          label: `Run B, ${openCell.path}: ${reading(openCell.b)}`,
          look: "twin",
          tag: { text: "B", at: "right" },
        });
      }
      return list;
    },
    [openCell],
  );
  const target = openCell?.a.boxes?.[0] ?? openCell?.b.boxes?.[0] ?? null;

  const focusCell = (document: string, path: string) => {
    const cell = table.current?.querySelector<HTMLElement>(
      `[data-cell="${CSS.escape(`${document}:${path}`)}"]`,
    );
    cell?.focus({ preventScroll: true });
    cell?.scrollIntoView({ block: "center", inline: "nearest" });
  };

  const step = (delta: 1 | -1) => {
    const cells = (out?.documents ?? []).flatMap((doc) =>
      doc.cells.filter((cell) => cell.change !== "same").map((cell) => ({ doc, cell })),
    );
    if (cells.length === 0) {
      announce("No cell differs");
      return;
    }
    const at = cells.findIndex((c) => c.doc.id === document && c.cell.path === field);
    const next =
      cells[(at < 0 ? (delta > 0 ? 0 : -1) : at + delta + cells.length) % cells.length] ??
      cells.at(-1)!;
    // The cell gets the keyboard first. Where the pages lie under the table, `select` then
    // hands it on to the page.
    focusCell(next.doc.id, next.cell.path);
    select(next.doc, next.cell);
  };

  useShortcuts([
    { key: "n", does: "Next cell that differs", run: () => step(1) },
    { key: "p", does: "Previous cell that differs", run: () => step(-1) },
    {
      key: "c",
      does: "Show only the cells that differ, or all",
      run: () => {
        here({ changed: !changed, ...(document && field ? { document, field } : {}) });
        announce(changed ? "Showing every cell" : "Showing only the cells that differ");
      },
    },
    { key: "]", does: "Next page", run: () => pages.current?.step(1) },
    { key: "[", does: "Previous page", run: () => pages.current?.step(-1) },
  ]);

  if (out === null) {
    return (
      <div className="empty">
        <h1>Compare two runs</h1>
        {loaded.error !== null ? (
          <Failure
            what="The two runs could not be compared"
            why={loaded.error.message}
            again={loaded.again}
            testId="compare-failure"
          />
        ) : (
          <p>Comparing the two runs.</p>
        )}
        <p>
          <Link to={{ screen: "runs" }}>Go to the runs</Link>
        </p>
      </div>
    );
  }

  const stale = loaded.stale && loaded.error !== null;
  // With the filter on, a field or a document where nothing differs is left out.
  const differs = (cell: ComparedCell) => cell.change !== "same";
  const fields = out.fields.filter(
    (path) =>
      !changed || out.documents.some((d) => d.cells.some((c) => c.path === path && differs(c))),
  );
  const documents = out.documents.filter((d) => !changed || d.cells.some(differs));
  const hidden = out.documents.length - documents.length;

  return (
    <div className="run compare">
      <section className="run-main" aria-label="The comparison">
        <div className="run-head">
          <h1>Compare two runs</h1>
          <dl className="sides">
            <Side letter="A" run={out.a} />
            <Side letter="B" run={out.b} />
          </dl>
          <p className="compare-summary" data-testid="compare-summary">
            {summary(out.counts)}
          </p>
          <p className="legend">
            {ORDER.filter((change) => change !== "same").map((change) => (
              <span key={change}>
                <span className="change" data-change={change}>
                  {SAID[change].tag}
                </span>{" "}
                {SAID[change].long}
              </span>
            ))}
          </p>
          <div className="run-tools">
            <label className="layer">
              <input
                type="checkbox"
                checked={changed}
                onChange={() =>
                  here({ changed: !changed, ...(document && field ? { document, field } : {}) })
                }
              />
              Changed only
            </label>
            <Link
              to={{ screen: "compare", a: b, b: a, ...(changed ? { changed: true } : {}) }}
              className="button"
            >
              Swap A and B
            </Link>
          </div>
          {loaded.error !== null ? (
            <Failure
              what="The two runs could not be compared again"
              why={loaded.error.message}
              again={loaded.again}
              testId="compare-failure"
            />
          ) : null}
          {stale ? <Old testId="old-compare">This table is from before the failure.</Old> : null}
        </div>

        {out.documents.length === 0 ? (
          <p className="quiet compare-none">The two runs read no document in common.</p>
        ) : documents.length === 0 ? (
          <p className="quiet compare-none" data-testid="nothing-changed">
            No cell differs. Switch off Changed only to see every cell.
          </p>
        ) : (
          <SideScroll
            className="grid-wrap"
            tabIndex={0}
            role="group"
            aria-label="Documents by fields, run A beside run B"
          >
            <table className="grid" ref={table} data-stale={stale}>
              <caption className="visually-hidden">
                Each document both runs read, with each field both runs have
              </caption>
              <thead>
                <tr>
                  <th scope="col" className="stay">
                    Document
                  </th>
                  {fields.map((path) => (
                    <th key={path} scope="col">
                      {path}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {documents.map((doc) => (
                  <tr key={doc.id}>
                    <th scope="row" className="stay">
                      <span className="docname">{doc.name}</span>
                    </th>
                    {fields.map((path) => {
                      const cell = doc.cells.find((c) => c.path === path);
                      if (!cell || (changed && !differs(cell))) return <td key={path} />;
                      const open = document === doc.id && field === path;
                      return (
                        <td key={path}>
                          <button
                            type="button"
                            className="cellbutton diffcell"
                            data-cell={`${doc.id}:${path}`}
                            data-change={cell.change}
                            aria-pressed={open}
                            aria-label={
                              cell.change === "same"
                                ? `${doc.name}, ${path}: ${reading(cell.a)}, the same`
                                : `${doc.name}, ${path}: ${SAID[cell.change].long}. Run A: ${reading(cell.a)}. Run B: ${reading(cell.b)}`
                            }
                            onClick={() => select(doc, cell)}
                          >
                            {cell.change === "same" ? (
                              <span className="diff-one">
                                {shownValue(cell.a) || cell.a.status}
                              </span>
                            ) : (
                              <>
                                <span className="change" data-change={cell.change}>
                                  {SAID[cell.change].tag}
                                </span>
                                <span className="diff-two">
                                  <span>
                                    <b aria-hidden="true">A</b>{" "}
                                    {shownValue(cell.a) || cell.a.status}
                                  </span>
                                  <span>
                                    <b aria-hidden="true">B</b>{" "}
                                    {shownValue(cell.b) || cell.b.status}
                                  </span>
                                </span>
                              </>
                            )}
                          </button>
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </SideScroll>
        )}
        {changed && hidden > 0 && documents.length > 0 ? (
          <p className="quiet compare-none">
            {hidden} {hidden === 1 ? "document" : "documents"} with no difference left out.
          </p>
        ) : null}

        {openCell && openDocument ? (
          <section className="run-detail" aria-label="The open cell">
            <h2>
              {openCell.path} <span className="quiet">in {openDocument.name}</span>{" "}
              <span className="change" data-change={openCell.change}>
                {SAID[openCell.change].tag}
              </span>
            </h2>
            <div className="readings">
              <Reading letter="A" field={openCell.a} />
              <Reading letter="B" field={openCell.b} />
            </div>
          </section>
        ) : null}

        {out.only_a.length + out.only_b.length + out.left_out.length > 0 ? (
          <section className="run-detail" aria-label="What is not compared">
            <h2>Not compared</h2>
            {out.only_a.length > 0 ? (
              <p data-testid="only-a">
                Fields only run A has: <Paths paths={out.only_a} />
              </p>
            ) : null}
            {out.only_b.length > 0 ? (
              <p data-testid="only-b">
                Fields only run B has: <Paths paths={out.only_b} />
              </p>
            ) : null}
            {out.left_out.length > 0 ? (
              <ul className="left-out" data-testid="left-out">
                {out.left_out.map((doc) => (
                  <li key={doc.id}>
                    <span className="docname">{doc.name}</span>: {doc.why}
                  </li>
                ))}
              </ul>
            ) : null}
          </section>
        ) : null}
      </section>

      <DocumentPages
        ref={pages}
        document={openCell ? (openDocument?.id ?? null) : null}
        name={openDocument?.name ?? ""}
        boxes={boxes}
        target={target}
        hint="Choose a cell of the table to see both readings on the page: run A with a single border, run B with a double one."
        onBack={() => {
          if (document && field) focusCell(document, field);
        }}
      />
    </div>
  );
}

function Side({ letter, run }: { letter: "A" | "B"; run: RunRow }) {
  return (
    <div>
      <dt>
        <span className="side-letter">{letter}</span>
      </dt>
      <dd>
        <Link to={{ screen: "run", run: run.id }}>{specNamed(run)}</Link>{" "}
        <span className="quiet">
          on {startedAt(run)}, spec <code title={run.spec}>{run.spec.slice(0, 8)}</code>
        </span>
      </dd>
    </div>
  );
}

function Paths({ paths }: { paths: readonly string[] }) {
  return (
    <>
      {paths.map((path, i) => (
        <span key={path}>
          {i > 0 ? ", " : ""}
          <code>{path}</code>
        </span>
      ))}
    </>
  );
}

function Reading({ letter, field }: { letter: "A" | "B"; field: FieldOut }) {
  const value = shownValue(field);
  return (
    <div className="reading" data-testid={`reading-${letter.toLowerCase()}`}>
      <h3>
        <span className="side-letter">{letter}</span>
        <span className="tag" data-tone={TONE[field.status]}>
          {field.status}
        </span>
      </h3>
      {value !== "" ? <p className="fieldvalue">{value}</p> : null}
      <p className="quiet">
        {field.page ? `Page ${field.page}` : "No place on a page"}
        {field.boxes && field.boxes.length > 1 ? `, ${field.boxes.length} boxes` : ""}
      </p>
      {field.message ? <p className="fieldmessage">{field.message}</p> : null}
    </div>
  );
}
