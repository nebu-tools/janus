// Calls to the workbench server. Types come from the server's OpenAPI document.
import type {
  CompareOut,
  DocumentRow,
  ExtractOut,
  Inspection,
  PageLayout,
  Pick,
  ReferenceIn,
  RunOut,
  RunReferenceOut,
  RunRow,
  RunStarted,
  SpecOut,
  SpecRow,
} from "./JanusApi.gen.ts";

export type {
  Box,
  CheckOut,
  ComparedCell,
  ComparedDocument,
  CompareOut,
  DocumentChecks,
  DocumentRow,
  ExtractOut,
  FieldOut,
  Heading,
  Hit,
  Inspection,
  Offer,
  PageLayout,
  PageSummary,
  Pick,
  ReferenceIn,
  Related,
  RunDocument,
  RunOut,
  RunReferenceOut,
  RunRow,
  RunStarted,
  SpecRow,
  TableSummary,
} from "./JanusApi.gen.ts";

/** The server said no, in its own words. */
export class ApiError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function failure(response: Response): Promise<ApiError> {
  let message = `the server answered ${response.status}`;
  try {
    const body: unknown = await response.json();
    const detail = (body as { detail?: unknown }).detail;
    if (typeof detail === "string") message = detail;
    else if (Array.isArray(detail)) {
      // Each problem with the place it is in: "body.documents.0: …".
      message = detail
        .map((d: { loc?: unknown; msg?: unknown }) => {
          const where = Array.isArray(d.loc) ? d.loc.join(".") : "";
          return `${where}${where ? ": " : ""}${String(d.msg ?? "")}`;
        })
        .join("; ");
    }
  } catch {
    // The body was not JSON; the status says enough.
  }
  return new ApiError(response.status, message);
}

/** How long an answer may take, in ms. An upload may take longer. */
const DEADLINE = 30_000;
const UPLOAD_DEADLINE = 300_000;

// Every request ends: with an answer, with the server's refusal in its own words, or with a
// message that says the server is out of reach or did not answer in time.
const body = <T>(response: Response) =>
  response.status === 204 ? Promise.resolve(undefined as T) : (response.json() as Promise<T>);

async function call<T>(
  path: string,
  init: RequestInit = {},
  deadline = DEADLINE,
  read: (response: Response) => Promise<T> = body,
): Promise<T> {
  const late = new AbortController();
  const timer = setTimeout(() => late.abort(), deadline);
  const asked = init.signal ?? null;
  const signal = asked ? AbortSignal.any([asked, late.signal]) : late.signal;
  try {
    const response = await fetch(path, { ...init, signal });
    if (!response.ok) throw await failure(response);
    return await read(response);
  } catch (error) {
    // A refusal, and a request the caller stopped, stay what they are.
    if (error instanceof ApiError || asked?.aborted) throw error;
    if (late.signal.aborted) {
      throw new Error(`the server did not answer in ${deadline / 1000} seconds`, { cause: error });
    }
    throw new Error("the server did not answer", { cause: error });
  } finally {
    clearTimeout(timer);
  }
}

const json = (method: string, body: unknown, signal?: AbortSignal): RequestInit => ({
  method,
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
  ...(signal ? { signal } : {}),
});

/** A file the server made, and the name it gave it. */
export interface Download {
  blob: Blob;
  name: string;
}

async function download(response: Response): Promise<Download> {
  const named = /filename="([^"]+)"/.exec(response.headers.get("content-disposition") ?? "");
  return { blob: await response.blob(), name: named?.[1] ?? "janus-run" };
}

const doc = (document: string) => `/api/documents/${document}`;
const spec = (name: string) => `/api/specs/${encodeURIComponent(name)}`;

export const api = {
  documents: (signal?: AbortSignal) =>
    call<DocumentRow[]>("/api/documents", signal ? { signal } : {}),
  addDocument: (file: File, engine: "pymupdf" | "pdfium" = "pymupdf") =>
    call<DocumentRow>(
      `/api/documents?name=${encodeURIComponent(file.name)}${engine === "pymupdf" ? "" : `&engine=${engine}`}`,
      { method: "POST", headers: { "content-type": "application/pdf" }, body: file },
      UPLOAD_DEADLINE,
    ),
  deleteDocument: (document: string) => call<void>(doc(document), { method: "DELETE" }),
  inspect: (document: string, find?: string, signal?: AbortSignal) =>
    call<Inspection>(
      `${doc(document)}/inspect${find ? `?find=${encodeURIComponent(find)}` : ""}`,
      signal ? { signal } : {},
    ),
  pageLayout: (document: string, page: number) =>
    call<PageLayout>(`${doc(document)}/pages/${page}`),
  /** Why a page image did not load: the request made again, for the words of its failure. */
  whyNot: (url: string) =>
    call(url, {}, DEADLINE, () => Promise.resolve("")).catch((error: unknown) => message(error)),
  pageImage: (document: string, page: number) => `${doc(document)}/pages/${page}/image?scale=2`,
  extract: (document: string, text: string, signal?: AbortSignal) =>
    call<ExtractOut>(`${doc(document)}/extract`, json("POST", { spec: text }, signal)),
  /** What the document prints inside a box, and the locators that find exactly it again. */
  pick: (
    document: string,
    page: number,
    box: readonly [number, number, number, number],
    signal?: AbortSignal,
  ) => call<Pick>(`${doc(document)}/pick`, json("POST", { page, box }, signal)),
  runs: (signal?: AbortSignal) => call<RunRow[]>("/api/runs", signal ? { signal } : {}),
  startRun: (text: string, name: string, documents: readonly string[]) =>
    call<RunStarted>("/api/runs", json("POST", { spec: text, name, documents })),
  /** The run, with the documents that changed after `since`: the `rev` of the answer the
   * caller has, or 0 for the whole run. */
  run: (run: string, since: number, signal?: AbortSignal) =>
    call<RunOut>(`/api/runs/${run}?since=${since}`, signal ? { signal } : {}),
  stopRun: (run: string) => call<RunRow>(`/api/runs/${run}/stop`, { method: "POST" }),
  resumeRun: (run: string) => call<RunRow>(`/api/runs/${run}/resume`, { method: "POST" }),
  deleteRun: (run: string) => call<void>(`/api/runs/${run}`, { method: "DELETE" }),
  exportRun: (run: string, format: "csv" | "json") =>
    call<Download>(`/api/runs/${run}/export?format=${format}`, {}, DEADLINE, download),
  runReference: (run: string, signal?: AbortSignal) =>
    call<RunReferenceOut>(`/api/runs/${run}/reference`, signal ? { signal } : {}),
  setRunReference: (run: string, body: ReferenceIn) =>
    call<RunReferenceOut>(`/api/runs/${run}/reference`, json("PUT", body)),
  deleteRunReference: (run: string) =>
    call<void>(`/api/runs/${run}/reference`, { method: "DELETE" }),
  deleteDocumentReference: (run: string, document: string) =>
    call<RunReferenceOut>(`/api/runs/${run}/reference/${document}`, { method: "DELETE" }),
  exportRunReference: (run: string, format: "csv" | "json") =>
    call<Download>(`/api/runs/${run}/reference/export?format=${format}`, {}, DEADLINE, download),
  compare: (a: string, b: string, signal?: AbortSignal) =>
    call<CompareOut>(`/api/compare/${a}/${b}`, signal ? { signal } : {}),
  specs: (signal?: AbortSignal) => call<SpecRow[]>("/api/specs", signal ? { signal } : {}),
  spec: (name: string) => call<SpecOut>(spec(name)),
  deleteSpec: (name: string) => call<void>(spec(name), { method: "DELETE" }),
  saveSpec: (name: string, text: string) => call<SpecRow>(spec(name), json("PUT", { text })),
};

export const message = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);
