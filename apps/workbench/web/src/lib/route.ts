// The workbench's places, as paths. What is chosen on a screen that someone may want to hand
// on, such as a cell of a run or the two runs being compared, is in the address too.

export type Route =
  | { screen: "documents" }
  | { screen: "inspect"; document: string }
  | { screen: "spec"; document: string }
  | { screen: "runs" }
  /** One run. `view` opens reference checks; `document` and `field` name the cell or check that is open. */
  | { screen: "run"; run: string; view?: "reference"; document?: string; field?: string }
  /** Run `a` beside run `b`. `changed` shows only the cells that differ. */
  | {
      screen: "compare";
      a: string;
      b: string;
      changed?: boolean;
      document?: string;
      field?: string;
    };

const HASH = /^[0-9a-f]{64}$/;
const isHash = (value: string | undefined | null): value is string =>
  typeof value === "string" && HASH.test(value);

/** The cell a query names: a document and a field of it, or neither. */
function cell(query: URLSearchParams): { document?: string; field?: string } {
  const document = query.get("doc");
  const field = query.get("field");
  return isHash(document) && field ? { document, field } : {};
}

export function parseRoute(path: string, search = ""): Route {
  const [, head, first, second, ...rest] = path.split("/");
  const query = new URLSearchParams(search);
  if (head === "d" && isHash(first) && rest.length === 0) {
    if (second === undefined || second === "") return { screen: "inspect", document: first };
    if (second === "spec") return { screen: "spec", document: first };
  }
  if (head === "runs" && rest.length === 0) {
    if ((first === undefined || first === "") && second === undefined) return { screen: "runs" };
    if (isHash(first) && (second === undefined || second === "")) {
      const view = query.get("view") === "reference" ? ({ view: "reference" } as const) : {};
      return { screen: "run", run: first, ...view, ...cell(query) };
    }
  }
  if (head === "compare" && isHash(first) && isHash(second) && rest.length === 0) {
    const changed = query.get("changed") === "1" ? { changed: true } : {};
    return { screen: "compare", a: first, b: second, ...changed, ...cell(query) };
  }
  return { screen: "documents" };
}

export function routePath(route: Route): string {
  const query = new URLSearchParams();
  if (route.screen === "run" && route.view === "reference") query.set("view", "reference");
  if (route.screen === "compare" && route.changed) query.set("changed", "1");
  if ((route.screen === "run" || route.screen === "compare") && route.document && route.field) {
    query.set("doc", route.document);
    query.set("field", route.field);
  }
  const tail = query.size > 0 ? `?${query}` : "";
  switch (route.screen) {
    case "inspect":
      return `/d/${route.document}`;
    case "spec":
      return `/d/${route.document}/spec`;
    case "runs":
      return "/runs";
    case "run":
      return `/runs/${route.run}${tail}`;
    case "compare":
      return `/compare/${route.a}/${route.b}${tail}`;
    default:
      return "/";
  }
}
