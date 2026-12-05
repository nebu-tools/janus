// Every run that was kept, the last one first. Two of them can be chosen and compared.
import { useEffect, useRef, useState } from "react";

import { api, message } from "../api/client.ts";
import type { RunRow } from "../api/client.ts";
import { useAnnounce } from "../lib/announce.tsx";
import { formatSeconds } from "../lib/format.ts";
import { useLiveRun } from "../lib/liveRun.ts";
import { countsSaid, going, runState, specNamed, startedAt, STATUSES } from "../lib/runs.ts";
import { useShortcuts } from "../lib/shortcuts.tsx";
import { Dialog } from "../ui/Dialog.tsx";
import { Failure, Old } from "../ui/Failure.tsx";
import { Link, useNav } from "../ui/nav.tsx";
import { SideScroll } from "../ui/SideScroll.tsx";
import { TONE } from "./Fields.tsx";
import { StartRun } from "./StartRun.tsx";

export function Runs() {
  const announce = useAnnounce();
  const { go } = useNav();
  const list = useLiveRun<"all", RunRow[]>(
    "all",
    () => ({ delay: 0, run: (_, signal) => api.runs(signal) }),
    [],
  );
  const rows = list.shown?.output ?? null;
  const [chosen, setChosen] = useState<readonly string[]>([]);
  const [asking, setAsking] = useState<string | null>(null);
  const [startOpen, setStartOpen] = useState(false);
  // Why the last stop, continue or removal of a run failed, by run.
  const [failed, setFailed] = useState<ReadonlyMap<string, string>>(new Map());
  const table = useRef<HTMLTableElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);

  // One call covers every run. It repeats only while one is going, and stops after a failure
  // until the person asks again.
  const busy = rows?.some(going) ?? false;
  const { again, pending, error } = list;
  useEffect(() => {
    if (!busy || error !== null || pending) return;
    const timer = setTimeout(again, 600);
    return () => clearTimeout(timer);
  }, [busy, error, pending, again]);

  // A run that ended is said once.
  const before = useRef(new Map<string, RunRow["status"]>());
  useEffect(() => {
    if (!rows) return;
    const ended: string[] = [];
    for (const row of rows) {
      const was = before.current.get(row.id);
      if ((was === "queued" || was === "running") && !going(row)) {
        ended.push(
          `The run of ${specNamed(row)} ${row.status === "stopped" ? "was stopped" : "ended"}: ${countsSaid(row.counts) || "nothing read"}`,
        );
      }
    }
    before.current = new Map(rows.map((row) => [row.id, row.status]));
    if (ended.length > 0) announce(ended.join(". "));
  }, [rows, announce]);

  const fail = (run: string, why: string | null) =>
    setFailed((now) => {
      const next = new Map(now);
      if (why === null) next.delete(run);
      else next.set(run, why);
      return next;
    });

  const stop = async (row: RunRow) => {
    fail(row.id, null);
    try {
      await api.stopRun(row.id);
      again();
    } catch (e) {
      fail(row.id, `Not stopped: ${message(e)}`);
    }
  };

  const resume = async (row: RunRow) => {
    fail(row.id, null);
    try {
      await api.resumeRun(row.id);
      announce(`Continuing the run of ${specNamed(row)}`);
      again();
    } catch (e) {
      fail(row.id, `Not continued: ${message(e)}`);
    }
  };

  const remove = async (row: RunRow) => {
    fail(row.id, null);
    try {
      await api.deleteRun(row.id);
    } catch (e) {
      fail(row.id, `Not removed: ${message(e)}`);
      return;
    }
    setAsking(null);
    setChosen((now) => now.filter((id) => id !== row.id));
    // The keyboard stays in the list: on the row that takes this one's place, or the one above.
    const buttons = [...(table.current?.querySelectorAll<HTMLElement>("[data-remove]") ?? [])];
    const at = buttons.findIndex((b) => b.dataset.remove === row.id);
    (buttons[at + 1] ?? buttons[at - 1] ?? heading.current)?.focus();
    announce("Run removed");
    again();
  };

  // The two chosen runs, the earlier one as A.
  const pair = (rows ?? [])
    .filter((row) => chosen.includes(row.id))
    .sort((x, y) => x.order - y.order);
  const [a, b] = pair;
  const compare =
    a && b && pair.length === 2 ? ({ screen: "compare", a: a.id, b: b.id } as const) : null;
  const choose = (id: string) =>
    setChosen((now) => (now.includes(id) ? now.filter((x) => x !== id) : [...now, id].slice(-2)));

  useShortcuts([
    {
      key: "c",
      does: "Compare the two chosen runs",
      run: () => {
        if (compare) go(compare);
        else announce("Choose two runs to compare");
      },
    },
  ]);

  return (
    <div className="documents runs">
      <div className="documents-head">
        <h1 ref={heading} tabIndex={-1}>
          Runs
        </h1>
        <span className="quiet">
          {chosen.length === 0
            ? "Choose two runs to compare them."
            : chosen.length === 1
              ? "Choose one more run."
              : ""}
        </span>
        {compare ? (
          <Link to={compare} className="button primary">
            Compare the two chosen
          </Link>
        ) : (
          <button
            type="button"
            className="button"
            aria-disabled="true"
            onClick={() => announce("Choose two runs to compare")}
          >
            Compare the two chosen
          </button>
        )}
        <button type="button" className="button primary" onClick={() => setStartOpen(true)}>
          New run
        </button>
      </div>
      {error !== null ? (
        <Failure
          what="The runs could not be loaded"
          why={error.message}
          again={again}
          testId="runs-failure"
        />
      ) : null}
      {list.stale && error !== null ? (
        <Old testId="old-runs">This list is from before the failure.</Old>
      ) : null}
      {rows === null ? (
        error === null ? (
          <p className="quiet documents-foot">Loading the runs.</p>
        ) : null
      ) : rows.length === 0 ? (
        <div className="empty dropzone">
          <h2>No runs yet</h2>
          <p>
            A run reads one spec from one or more documents and keeps every value with its page and
            box. Start one with a saved spec, or open a document, write its spec, and choose Run on
            documents.
          </p>
          <p className="empty-actions">
            <button type="button" className="button primary" onClick={() => setStartOpen(true)}>
              Start a run
            </button>
            <Link to={{ screen: "documents" }}>Go to the documents</Link>
          </p>
        </div>
      ) : (
        <SideScroll className="runs-wrap">
          <table
            className="doctable runtable"
            ref={table}
            data-stale={list.stale && error !== null}
          >
            <caption className="visually-hidden">Runs, the last one started first</caption>
            <thead>
              <tr>
                <th scope="col" className="stay pick">
                  <span className="visually-hidden">Compare</span>
                </th>
                <th scope="col" className="stay started">
                  Started
                </th>
                <th scope="col">Spec</th>
                <th scope="col" className="num">
                  Documents
                </th>
                <th scope="col">Fields by status</th>
                <th scope="col" className="num">
                  Time
                </th>
                <th scope="col">State</th>
                <th scope="col">
                  <span className="visually-hidden">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.id} data-status={row.status ?? "queued"}>
                  <td className="stay pick">
                    <input
                      type="checkbox"
                      aria-label={`Choose the run of ${specNamed(row)} started ${startedAt(row)} for comparing`}
                      checked={chosen.includes(row.id)}
                      onChange={() => choose(row.id)}
                    />
                  </td>
                  <th scope="row" className="stay started">
                    <Link to={{ screen: "run", run: row.id }} className="docname">
                      {startedAt(row)}
                    </Link>
                  </th>
                  <td>
                    <span className="runspec">{specNamed(row)}</span>
                    <code className="quiet runhash" title={row.spec}>
                      {row.spec.slice(0, 8)}
                    </code>
                  </td>
                  <td className="num">{going(row) ? `${row.ended} of ${row.total}` : row.total}</td>
                  <td>
                    <span className="counts">
                      {STATUSES.filter((status) => (row.counts?.[status] ?? 0) > 0).map(
                        (status) => (
                          <span key={status} className="tag" data-tone={TONE[status]}>
                            {row.counts?.[status]} {status}
                          </span>
                        ),
                      )}
                    </span>
                  </td>
                  <td className="num">{formatSeconds(row.seconds ?? 0)}</td>
                  <td className="status">
                    {going(row) ? (
                      <span className="progress">
                        <progress
                          max={row.total}
                          value={row.ended}
                          aria-label={`Documents read by the run of ${specNamed(row)}`}
                        />
                        <span className="quiet">{runState(row)}</span>
                      </span>
                    ) : (
                      <span
                        className="state"
                        data-tone={row.status === "done" ? "good" : undefined}
                      >
                        {runState(row)}
                      </span>
                    )}
                  </td>
                  <td className="actions">
                    {going(row) ? (
                      <button
                        type="button"
                        className="button"
                        aria-label={`Stop the run of ${specNamed(row)} started ${startedAt(row)}`}
                        onClick={() => void stop(row)}
                      >
                        Stop
                      </button>
                    ) : row.status === "stopped" && row.ended < row.total ? (
                      <button
                        type="button"
                        className="button"
                        aria-label={`Continue the run of ${specNamed(row)} started ${startedAt(row)}`}
                        onClick={() => void resume(row)}
                      >
                        Continue
                      </button>
                    ) : null}
                    {asking === row.id ? (
                      <>
                        <span className="quiet">Remove it?</span>
                        <button
                          key="yes"
                          type="button"
                          className="button"
                          autoFocus
                          data-remove={row.id}
                          aria-label={`Yes, remove the run started ${startedAt(row)}`}
                          onClick={() => void remove(row)}
                        >
                          Remove
                        </button>
                        <button
                          key="keep"
                          type="button"
                          className="button"
                          onClick={() => setAsking(null)}
                        >
                          Keep
                        </button>
                      </>
                    ) : (
                      <button
                        key="remove"
                        type="button"
                        className="button"
                        data-remove={row.id}
                        aria-label={`Remove the run of ${specNamed(row)} started ${startedAt(row)}`}
                        onClick={() => {
                          fail(row.id, null);
                          setAsking(row.id);
                        }}
                      >
                        Remove
                      </button>
                    )}
                    {failed.has(row.id) ? (
                      <p className="rowerror" role="alert">
                        {failed.get(row.id)}
                      </p>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </SideScroll>
      )}
      {rows !== null && rows.length > 0 ? (
        <p className="quiet documents-foot">
          A run is kept, with its spec's text and every value it read, until you remove it.
        </p>
      ) : null}
      <Dialog title="Start a run" open={startOpen} onClose={() => setStartOpen(false)}>
        {startOpen ? <StartRun /> : null}
      </Dialog>
    </div>
  );
}
