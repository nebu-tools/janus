// The dialog that starts a run: the spec in the editor over the documents chosen here.
import { useState } from "react";

import { api, message } from "../api/client.ts";
import type { DocumentRow } from "../api/client.ts";
import { useLiveRun } from "../lib/liveRun.ts";
import { Failure, Old } from "../ui/Failure.tsx";
import { useNav } from "../ui/nav.tsx";

interface Props {
  /** The spec's text, as the editor holds it. It need not be saved. */
  text: string;
  name: string;
  /** The document that is open: it is chosen to begin with. */
  open: string;
}

const NO_ROWS: readonly DocumentRow[] = [];

export function StartRun({ text, name, open }: Props) {
  const { go } = useNav();
  const list = useLiveRun<"all", DocumentRow[]>(
    "all",
    () => ({ delay: 0, run: (_, signal) => api.documents(signal) }),
    [],
  );
  const rows = list.shown?.output ?? NO_ROWS;
  const ready = rows.filter((row) => row.status === "ready");
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set([open]));
  const [starting, setStarting] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const picked = ready.filter((row) => chosen.has(row.id));

  const start = async () => {
    setFailed(null);
    setProblem(null);
    setStarting(true);
    try {
      const started = await api.startRun(
        text,
        name,
        picked.map((row) => row.id),
      );
      if (started.problem) {
        const at = started.problem.line ? `Line ${started.problem.line}: ` : "";
        setProblem(`${at}${started.problem.message}`);
      } else if (started.run) {
        go({ screen: "run", run: started.run.id });
      }
    } catch (e) {
      setFailed(message(e));
    } finally {
      setStarting(false);
    }
  };

  const toggle = (id: string) =>
    setChosen((now) => {
      const next = new Set(now);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  const all = ready.length > 0 && picked.length === ready.length;

  return (
    <div className="startrun">
      <p>
        Runs {name ? <strong>{name}</strong> : "the text in the editor"} as it is now, saved or not.
        The run keeps the text and every value it reads.
      </p>
      {list.error !== null ? (
        <Failure
          what="The documents could not be loaded"
          why={list.error.message}
          again={list.again}
          testId="run-documents-failure"
        />
      ) : null}
      {list.error !== null && rows.length > 0 ? (
        <Old testId="old-run-documents">This list is from before the failure.</Old>
      ) : null}
      {list.shown === null && list.pending ? <p className="quiet">Loading the documents.</p> : null}
      {list.shown !== null && ready.length === 0 ? (
        <p className="quiet">No document is read yet.</p>
      ) : null}
      {ready.length > 0 ? (
        <fieldset className="choose" data-stale={list.error !== null}>
          <legend>Documents</legend>
          <label className="layer choose-all">
            <input
              type="checkbox"
              checked={all}
              onChange={() => setChosen(all ? new Set() : new Set(ready.map((row) => row.id)))}
            />
            All {ready.length} documents
          </label>
          <ul className="choose-list">
            {ready.map((row) => (
              <li key={row.id}>
                <label className="layer">
                  <input
                    type="checkbox"
                    checked={chosen.has(row.id)}
                    onChange={() => toggle(row.id)}
                  />
                  <span className="choose-name">{row.name}</span>
                  <span className="quiet">
                    {row.pages} {row.pages === 1 ? "page" : "pages"}
                  </span>
                </label>
              </li>
            ))}
          </ul>
        </fieldset>
      ) : null}
      {problem !== null ? (
        <p className="notice problem" role="alert" data-testid="run-problem">
          The spec does not load, so no run was started. {problem}
        </p>
      ) : null}
      {failed !== null ? (
        <Failure what="The run was not started" why={failed} testId="start-failure" />
      ) : null}
      <div className="startrun-foot">
        <span className="quiet">
          {picked.length} of {ready.length} chosen
        </span>
        <button
          type="button"
          className="button primary"
          disabled={picked.length === 0 || starting}
          onClick={() => void start()}
        >
          {starting ? "Starting" : "Start the run"}
        </button>
      </div>
    </div>
  );
}
