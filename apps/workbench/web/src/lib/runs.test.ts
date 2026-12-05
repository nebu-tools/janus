import { describe, expect, it } from "vite-plus/test";

import type { FieldOut, RunDocument, RunRow } from "../api/client.ts";
import { countsSaid, documentState, fieldOf, isCell, merged, runState, specNamed } from "./runs.ts";

type RunStatus = RunRow["status"];
type DocumentStatus = NonNullable<RunDocument["status"]>;

const run = (status: RunStatus, ended = 0, total = 0, rev = 0): RunRow => ({
  id: "r".repeat(64),
  order: 1,
  started: "2026-11-29T10:00:00+00:00",
  spec: "0123456789abcdef".repeat(4),
  spec_name: "",
  status,
  total,
  ended,
  seconds: 0,
  counts: {},
  rev,
});
const doc = (status: DocumentStatus, error?: string, id = "d".repeat(64)): RunDocument => ({
  id,
  name: "a.pdf",
  status,
  ...(error ? { error } : {}),
});
const field = (path: string): FieldOut => ({ path, status: "extracted" });

describe("a run in words", () => {
  it("says how far it is", () => {
    expect(runState(run("queued", 0, 1))).toBe("Waiting");
    expect(runState(run("running", 1, 3))).toBe("Running, 1 of 3 documents");
    expect(runState(run("stopped", 2, 3))).toBe("Stopped after 2 of 3 documents");
    expect(runState(run("running", 0, 1))).toBe("Running, 0 of 1 document");
    expect(runState(run("done", 1, 1))).toBe("Done");
  });

  it("says what became of each document", () => {
    const stopped = run("stopped");
    expect(documentState(stopped, doc("done"))).toBe("Read");
    expect(documentState(stopped, doc("waiting"))).toBe("Not read: the run was stopped");
    expect(documentState(run("running"), doc("waiting"))).toBe("Waiting");
    expect(documentState(stopped, doc("failed", "the document was removed"))).toBe(
      "Failed: the document was removed",
    );
  });

  it("counts by status in the library's words, the extracted first", () => {
    expect(countsSaid({ missing: 2, extracted: 8, invalid: 0 })).toBe("8 extracted, 2 missing");
    expect(countsSaid({})).toBe("");
    expect(countsSaid(undefined)).toBe("");
  });

  it("names a spec without a name by its hash", () => {
    expect(specNamed(run("done"))).toBe("Spec 01234567");
    expect(specNamed({ ...run("done"), spec_name: "Invoice" })).toBe("Invoice");
  });

  it("tells a field from a cell of its records", () => {
    expect(isCell("lines/0/qty")).toBe(true);
    expect(isCell("shipping/method")).toBe(false);
    expect(fieldOf("lines/0/qty")).toBe("lines");
    expect(fieldOf("group/lines/12/qty")).toBe("group/lines");
    expect(fieldOf("total")).toBe("total");
  });
});

describe("what a screen holds of a run", () => {
  const [a, b, c] = ["a", "b", "c"].map((letter) => letter.repeat(64)) as [string, string, string];
  const first = {
    run: run("running", 1, 3, 2),
    fields: ["number"],
    spec_text: "fields: {}",
    documents: [
      doc("done", undefined, a),
      doc("running", undefined, b),
      doc("waiting", undefined, c),
    ],
    results: { [a]: [field("number")] },
  };

  it("is the first answer as it came", () => {
    expect(merged(null, first)).toEqual(first);
  });

  it("takes the documents a later answer names and keeps the others, in the run's order", () => {
    const held = merged(null, first);
    const later = {
      run: run("running", 2, 3, 4),
      fields: ["number"],
      spec_text: null,
      documents: [doc("running", undefined, c), doc("done", undefined, b)],
      results: { [b]: [field("number"), field("total")] },
    };
    const now = merged(held, later);
    expect(now.run.rev).toBe(4);
    expect(now.spec_text).toBe("fields: {}");
    expect(now.documents.map((d) => [d.id, d.status])).toEqual([
      [a, "done"],
      [b, "done"],
      [c, "running"],
    ]);
    expect(Object.keys(now.results)).toEqual([a, b]);
    expect(now.results[a]).toBe(held.results[a]);
    // What was held is not changed.
    expect(held.documents.map((d) => d.status)).toEqual(["done", "running", "waiting"]);
  });

  it("changes nothing for an answer that names no document", () => {
    const held = merged(null, first);
    const same = merged(held, { ...first, spec_text: null, documents: [], results: {} });
    expect(same.documents).toEqual(held.documents);
    expect(same.results).toEqual(held.results);
  });

  it("starts again for another run", () => {
    const other = { ...first, run: { ...first.run, id: "o".repeat(64) }, documents: [] };
    expect(merged(merged(null, first), other).documents).toEqual([]);
  });
});
