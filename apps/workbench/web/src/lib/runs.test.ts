import { describe, expect, it } from "vite-plus/test";

import type { RunRow } from "../api/client.ts";
import { countsSaid, documentState, fieldOf, isCell, runState, specNamed } from "./runs.ts";

type RunStatus = NonNullable<RunRow["status"]>;
type DocumentStatus = NonNullable<RunRow["documents"][number]["status"]>;

const run = (status: RunStatus, documents: RunRow["documents"]): RunRow => ({
  id: "r".repeat(64),
  order: 1,
  started: "2026-11-29T10:00:00+00:00",
  spec: "0123456789abcdef".repeat(4),
  spec_name: "",
  status,
  documents,
});
const doc = (status: DocumentStatus, error?: string) => ({
  id: "d".repeat(64),
  name: "a.pdf",
  status,
  ...(error ? { error } : {}),
});

describe("a run in words", () => {
  it("says how far it is", () => {
    expect(runState(run("queued", [doc("waiting")]))).toBe("Waiting");
    expect(runState(run("running", [doc("done"), doc("running"), doc("waiting")]))).toBe(
      "Running, 1 of 3 documents",
    );
    expect(runState(run("stopped", [doc("done"), doc("failed", "x"), doc("waiting")]))).toBe(
      "Stopped after 2 of 3 documents",
    );
    expect(runState(run("done", [doc("done")]))).toBe("Done");
  });

  it("says what became of each document", () => {
    const stopped = run("stopped", []);
    expect(documentState(stopped, doc("done"))).toBe("Read");
    expect(documentState(stopped, doc("waiting"))).toBe("Not read: the run was stopped");
    expect(documentState(run("running", []), doc("waiting"))).toBe("Waiting");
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
    expect(specNamed(run("done", []))).toBe("Spec 01234567");
    expect(specNamed({ ...run("done", []), spec_name: "Invoice" })).toBe("Invoice");
  });

  it("tells a field from a cell of its records", () => {
    expect(isCell("lines/0/qty")).toBe(true);
    expect(isCell("shipping/method")).toBe(false);
    expect(fieldOf("lines/0/qty")).toBe("lines");
    expect(fieldOf("group/lines/12/qty")).toBe("group/lines");
    expect(fieldOf("total")).toBe("total");
  });
});
