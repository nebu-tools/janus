import { describe, expect, it } from "vite-plus/test";

import { parseRoute, routePath } from "./route.ts";
import type { Route } from "./route.ts";

const A = "a".repeat(64);
const B = "b".repeat(64);
const D = "d".repeat(64);

describe("routes", () => {
  it("reads the three places of a document", () => {
    expect(parseRoute("/")).toEqual({ screen: "documents" });
    expect(parseRoute(`/d/${A}`)).toEqual({ screen: "inspect", document: A });
    expect(parseRoute(`/d/${A}/spec`)).toEqual({ screen: "spec", document: A });
  });

  it("sends anything else to the documents", () => {
    for (const path of ["/d/short", `/d/${A}/other`, `/d/${A}/spec/more`, "/nowhere"]) {
      expect(parseRoute(path)).toEqual({ screen: "documents" });
    }
    for (const path of ["/runs/short", `/runs/${A}/more`, `/compare/${A}`, `/compare/${A}/x`]) {
      expect(parseRoute(path)).toEqual({ screen: "documents" });
    }
  });

  it("reads the runs, a run and its open cell", () => {
    expect(parseRoute("/runs")).toEqual({ screen: "runs" });
    expect(parseRoute(`/runs/${A}`)).toEqual({ screen: "run", run: A });
    expect(parseRoute(`/runs/${A}`, `?doc=${D}&field=lines%2F0%2Fqty`)).toEqual({
      screen: "run",
      run: A,
      document: D,
      field: "lines/0/qty",
    });
    expect(parseRoute(`/runs/${A}`, `?view=reference&doc=${D}&field=total%2Famount`)).toEqual({
      screen: "run",
      run: A,
      view: "reference",
      document: D,
      field: "total/amount",
    });
    // Half a cell is no cell.
    expect(parseRoute(`/runs/${A}`, `?doc=${D}`)).toEqual({ screen: "run", run: A });
    expect(parseRoute(`/runs/${A}`, "?doc=nothing&field=total")).toEqual({ screen: "run", run: A });
  });

  it("reads two runs side by side, the filter and the open cell", () => {
    expect(parseRoute(`/compare/${A}/${B}`)).toEqual({ screen: "compare", a: A, b: B });
    expect(parseRoute(`/compare/${A}/${B}`, `?changed=1&doc=${D}&field=total`)).toEqual({
      screen: "compare",
      a: A,
      b: B,
      changed: true,
      document: D,
      field: "total",
    });
  });

  it("writes every place as the path it is read from", () => {
    const routes: Route[] = [
      { screen: "documents" },
      { screen: "inspect", document: A },
      { screen: "spec", document: A },
      { screen: "runs" },
      { screen: "run", run: A },
      { screen: "run", run: A, document: D, field: "shipping/method" },
      { screen: "run", run: A, view: "reference" },
      { screen: "run", run: A, view: "reference", document: D, field: "total/amount" },
      { screen: "compare", a: A, b: B },
      { screen: "compare", a: A, b: B, changed: true },
      { screen: "compare", a: A, b: B, changed: true, document: D, field: "a b&c=d" },
    ];
    for (const route of routes) {
      const [path, search = ""] = routePath(route).split("?");
      expect(parseRoute(path!, search && `?${search}`)).toEqual(route);
    }
    expect(routePath({ screen: "compare", a: A, b: B, changed: true })).toBe(
      `/compare/${A}/${B}?changed=1`,
    );
  });
});
