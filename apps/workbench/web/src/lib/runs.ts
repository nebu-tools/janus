// Words and small sums for runs, shared by the screens that show them.
import type { FieldOut, RunDocument, RunOut, RunRow } from "../api/client.ts";

export const STATUSES = [
  "extracted",
  "missing",
  "invalid",
  "ambiguous",
  "incomplete",
  "unconfirmed",
] as const;

export const going = (run: Pick<RunRow, "status">) =>
  run.status === "queued" || run.status === "running" || run.status === undefined;

/** A run as a screen holds it: every document, and what was read from each one that is done.
 * The server sends the whole of it once and then only what changed. */
export interface RunView {
  run: RunRow;
  fields: readonly string[];
  spec_text: string;
  documents: readonly RunDocument[];
  results: Readonly<Record<string, readonly FieldOut[]>>;
}

/** What a screen holds of a run, with an answer of the server put into it. `have` is null for
 * the first answer, which names every document. A later answer names the documents that
 * changed since, and they take the place of the ones held, by their hashes. */
export function merged(have: RunView | null, answer: RunOut): RunView {
  if (have === null || have.run.id !== answer.run.id) {
    return {
      run: answer.run,
      fields: answer.fields,
      spec_text: answer.spec_text ?? "",
      documents: answer.documents,
      results: answer.results,
    };
  }
  const changed = new Map(answer.documents.map((d) => [d.id, d]));
  return {
    run: answer.run,
    fields: answer.fields,
    spec_text: answer.spec_text ?? have.spec_text,
    documents: have.documents.map((d) => changed.get(d.id) ?? d),
    results: { ...have.results, ...answer.results },
  };
}

/** A run's counts in words: "8 extracted, 2 missing". Empty when nothing was read. */
export function countsSaid(counts: Readonly<Record<string, number>> | undefined): string {
  return STATUSES.filter((status) => (counts?.[status] ?? 0) > 0)
    .map((status) => `${counts?.[status]} ${status}`)
    .join(", ");
}

/** What a run is doing, in words. */
export function runState(run: RunRow): string {
  const of = `${run.ended} of ${run.total} ${run.total === 1 ? "document" : "documents"}`;
  switch (run.status ?? "queued") {
    case "queued":
      return "Waiting";
    case "running":
      return `Running, ${of}`;
    case "stopped":
      return `Stopped after ${of}`;
    default:
      return "Done";
  }
}

/** What a run has done with one document, in words. */
export function documentState(run: Pick<RunRow, "status">, document: RunDocument): string {
  switch (document.status ?? "waiting") {
    case "done":
      return "Read";
    case "failed":
      return `Failed: ${document.error ?? "no reason was given"}`;
    case "running":
      return "Reading";
    default:
      return run.status === "stopped" ? "Not read: the run was stopped" : "Waiting";
  }
}

/** When a run started, as the reader's own clock writes it. */
export const startedAt = (run: Pick<RunRow, "started">) =>
  new Date(run.started).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "medium" });

/** The first characters of a hash, enough to tell two apart on screen. */
export const short = (hash: string) => hash.slice(0, 8);

export const specNamed = (run: Pick<RunRow, "spec_name" | "spec">) =>
  run.spec_name === "" ? `Spec ${short(run.spec)}` : run.spec_name;

/** Whether a path is a cell of a record, such as `lines/0/qty`. */
export const isCell = (path: string) => path.split("/").some((part) => /^\d+$/.test(part));

/** The field of a spec that a path belongs to: `lines` for `lines/0/qty`. */
export function fieldOf(path: string): string {
  const parts = path.split("/");
  const at = parts.findIndex((part) => /^\d+$/.test(part));
  return at < 0 ? path : parts.slice(0, at).join("/");
}

/** A field with the cells of its records, out of everything a run read from a document. */
export const withCells = (fields: readonly FieldOut[], path: string) =>
  fields.filter((f) => f.path === path || (f.path.startsWith(`${path}/`) && isCell(f.path)));
