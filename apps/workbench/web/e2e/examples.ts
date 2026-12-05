// The example documents of this repository, and how a test puts one on the server.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { APIRequestContext } from "@playwright/test";

const EXAMPLES = join(import.meta.dirname, "..", "..", "..", "..", "examples");

export type Example = "invoice" | "purchase-order" | "parts-list";

export const pdf = (example: Example) => ({
  name: `${example}.pdf`,
  mimeType: "application/pdf",
  buffer: readFileSync(join(EXAMPLES, example, "document.pdf")),
});

export const spec = (example: Example) =>
  readFileSync(join(EXAMPLES, example, "spec.yaml"), "utf8");

interface Row {
  id: string;
  status: string;
}

/** Send the example and wait until it is read. Sending it again gives the same document. */
export const ready = async (request: APIRequestContext, example: Example): Promise<string> => {
  const file = pdf(example);
  const sent = await request.post(`/api/documents?name=${file.name}`, {
    headers: { "content-type": "application/pdf" },
    data: file.buffer,
  });
  const { id } = (await sent.json()) as Row;
  for (let i = 0; i < 200; i++) {
    const rows = (await (await request.get("/api/documents")).json()) as Row[];
    const row = rows.find((r) => r.id === id);
    if (row?.status === "ready") return id;
    if (row?.status === "failed") throw new Error(`${example} could not be read`);
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`${example} was not read in time`);
};

interface RunRow {
  id: string;
  status: string;
}

/** Run a spec over documents and wait until the run has ended. Returns the run's hash. */
export const ran = async (
  request: APIRequestContext,
  text: string,
  documents: readonly string[],
  name = "",
): Promise<string> => {
  const sent = await request.post("/api/runs", { data: { spec: text, name, documents } });
  const { run } = (await sent.json()) as { run: RunRow | null };
  if (!run) throw new Error("the spec did not load, so no run was started");
  for (let i = 0; i < 200; i++) {
    const now = (await (await request.get(`/api/runs/${run.id}`)).json()) as { run: RunRow };
    if (now.run.status === "done" || now.run.status === "stopped") return run.id;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("the run did not end in time");
};

/** Remove every run, so a test starts from an empty list. */
export const noRuns = async (request: APIRequestContext) => {
  const rows = (await (await request.get("/api/runs")).json()) as RunRow[];
  for (const row of rows) await request.delete(`/api/runs/${row.id}`);
};

/** A run's own address, with whatever the page asks after `?`. */
export const runUrl = (run: string) => new RegExp(`/api/runs/${run}(\\?.*)?$`);

/** The answer to a request for a run, as far as a test changes it. */
export interface RunAnswer {
  run: { status: string; total: number; ended: number };
  documents: { id: string; status: string }[];
  results: Record<string, unknown[]>;
}

/** A run's answer as it would be at another moment: the run's state and each document's.
 * Only a document that is done has results. */
export const runAt = <T extends RunAnswer>(real: T, status: string, states: string[]): T => ({
  ...real,
  run: {
    ...real.run,
    status,
    ended: states.filter((state) => state === "done" || state === "failed").length,
  },
  documents: real.documents.map((d, i) => ({ ...d, status: states[i]! })),
  results: Object.fromEntries(
    real.documents.flatMap((d, i) => (states[i] === "done" ? [[d.id, real.results[d.id]!]] : [])),
  ),
});
