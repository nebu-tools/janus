// The dialog that starts a run: either the spec in the editor or a saved spec, over the
// documents chosen here.
import { useState } from "react";

import { api, message } from "../api/client.ts";
import type { DocumentRow, SpecRow } from "../api/client.ts";
import { useLiveRun } from "../lib/liveRun.ts";
import { Failure, Old } from "../ui/Failure.tsx";
import { Link, useNav } from "../ui/nav.tsx";

interface Props {
  /** The spec's text, as the editor holds it. Omit to choose a saved spec instead. */
  text?: string | undefined;
  name?: string | undefined;
  /** The document that is open: it is chosen to begin with. */
  open?: string | undefined;
}

const NO_ROWS: readonly DocumentRow[] = [];
const NO_SPECS: readonly SpecRow[] = [];

export function StartRun({ text, name = "", open }: Props) {
  const fromSaved = text === undefined;
  const { go } = useNav();
  const list = useLiveRun<"all", DocumentRow[]>(
    "all",
    () => ({ delay: 0, run: (_, signal) => api.documents(signal) }),
    [],
  );
  const specsList = useLiveRun<"specs" | "skip", SpecRow[]>(
    fromSaved ? "specs" : "skip",
    () => ({
      delay: 0,
      run: (mode, signal) => (mode === "specs" ? api.specs(signal) : Promise.resolve([])),
    }),
    [],
  );
  const rows = list.shown?.output ?? NO_ROWS;
  const ready = rows.filter((row) => row.status === "ready");
  const specs = specsList.shown?.output ?? NO_SPECS;
  const [specName, setSpecName] = useState("");
  const selectedSpec = specs.some((s) => s.name === specName) ? specName : (specs[0]?.name ?? "");
  const [chosen, setChosen] = useState<ReadonlySet<string>>(() => new Set(open ? [open] : []));
  const [starting, setStarting] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const picked = ready.filter((row) => chosen.has(row.id));

  const start = async () => {
    setFailed(null);
    setProblem(null);
    setStarting(true);
    try {
      let specText = text;
      let runName = name;
      if (specText === undefined) {
        if (!selectedSpec) return;
        const loaded = await api.spec(selectedSpec);
        specText = loaded.text;
        runName = loaded.name;
      }
      const started = await api.startRun(
        specText,
        runName,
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
  const canStart = picked.length > 0 && !starting && (!fromSaved || selectedSpec !== "");

  return (
    <div className="startrun">
      {fromSaved ? (
        <p>
          Choose a saved spec and the documents to run it on. The run keeps the spec's text and
          every value it reads.
        </p>
      ) : (
        <p>
          Runs {name ? <strong>{name}</strong> : "the text in the editor"} as it is now, saved or
          not. The run keeps the text and every value it reads.
        </p>
      )}
      {fromSaved ? (
        <>
          {specsList.error !== null ? (
            <Failure
              what="The saved specs could not be loaded"
              why={specsList.error.message}
              again={specsList.again}
              testId="run-specs-failure"
            />
          ) : null}
          {specsList.error !== null && specs.length > 0 ? (
            <Old testId="old-run-specs">This list is from before the failure.</Old>
          ) : null}
          {specsList.shown === null && specsList.pending ? (
            <p className="quiet">Loading the saved specs.</p>
          ) : null}
          {specsList.shown !== null && specs.length === 0 ? (
            <p className="quiet">
              No saved specs yet. Open a document in{" "}
              <Link to={{ screen: "documents" }}>Documents</Link> and save a spec first.
            </p>
          ) : null}
          {specs.length > 0 ? (
            <div className="startrun-spec" data-stale={specsList.error !== null}>
              <label htmlFor="startrun-spec-select">Saved spec</label>
              <select
                id="startrun-spec-select"
                className="select"
                value={selectedSpec}
                onChange={(event) => {
                  setSpecName(event.currentTarget.value);
                  setProblem(null);
                  setFailed(null);
                }}
              >
                {specs.map((spec) => (
                  <option key={spec.name} value={spec.name}>
                    {spec.name}
                  </option>
                ))}
              </select>
            </div>
          ) : null}
        </>
      ) : null}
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
          disabled={!canStart}
          onClick={() => void start()}
        >
          {starting ? "Starting" : "Start the run"}
        </button>
      </div>
    </div>
  );
}
