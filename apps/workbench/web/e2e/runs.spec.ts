// Runs: a spec over documents, started from the spec editor, listed, opened cell by cell,
// stopped, exported and removed.
import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import type { Page, Route } from "@playwright/test";

import { noRuns, ran, ready, spec } from "./examples.ts";
import { announcer, tabTo, write } from "./steps.ts";

const grid = (page: Page) => page.getByRole("table", { name: /Each document of the run/ });
const cell = (page: Page, document: string, field: string) =>
  grid(page).getByRole("button", { name: new RegExp(`^${document}, ${field}: `) });

test("a run is started from the spec editor and opens document by field", async ({
  page,
  request,
}) => {
  const invoice = await ready(request, "invoice");
  await ready(request, "purchase-order");
  await page.goto(`/d/${invoice}/spec`);
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  // With nothing in the editor there is nothing to run.
  const open = page.getByRole("button", { name: "Run on documents" });
  await expect(open).toBeDisabled();
  await write(page, spec("invoice"));
  await page.getByRole("textbox", { name: "Spec name" }).fill("Workshop invoice");
  await expect(page.getByRole("region", { name: "Results" })).toContainText("8 fields extracted");

  await open.click();
  const dialog = page.getByRole("dialog", { name: "Run on documents" });
  await expect(dialog).toContainText("Runs Workshop invoice as it is now, saved or not.");
  // The open document is chosen. The others are offered.
  await expect(dialog.getByRole("checkbox", { name: /^invoice\.pdf/ })).toBeChecked();
  const order = dialog.getByRole("checkbox", { name: /^purchase-order\.pdf/ });
  await expect(order).not.toBeChecked();
  await order.check();
  await expect(dialog).toContainText("2 of ");
  await dialog.getByRole("button", { name: "Start the run" }).click();

  // The run opens. Its table has a row for each document and a column for each field.
  await expect(page).toHaveURL(/\/runs\/[0-9a-f]{64}$/);
  await expect(page).toHaveTitle("Run · Janus workbench");
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Workshop invoice");
  await expect(page.getByRole("region", { name: "The run" })).toContainText("Done");
  await expect(grid(page).getByRole("columnheader")).toHaveText([
    "Document",
    "Read",
    "number",
    "date",
    "customer",
    "due",
    "lines",
    "subtotal",
    "vat",
    "total",
  ]);
  await expect(grid(page).getByRole("row")).toHaveCount(3);
  await expect(cell(page, "invoice\\.pdf", "total")).toHaveText("391.20 GBP");
  await expect(cell(page, "invoice\\.pdf", "lines")).toHaveText("4 records");
  // A field that is not extracted has a mark beside its status, and says it in its name.
  const missing = cell(page, "purchase-order\\.pdf", "customer");
  await expect(missing).toHaveAccessibleName("purchase-order.pdf, customer: no value, missing");
  await expect(missing.locator(".cellmark")).toHaveText("!");
  await expect(grid(page).getByRole("row", { name: /^invoice\.pdf/ })).toContainText("Read in");
  await expect(page.locator(".pages-hint")).toContainText("Choose a cell of the table");

  // A cell opens the document at the page and the box.
  await cell(page, "invoice\\.pdf", "total").click();
  await expect(page).toHaveURL(new RegExp(`\\?doc=${invoice}&field=total$`));
  await expect(announcer(page)).toHaveText("invoice.pdf, total: 391.20 GBP, extracted, page 1");
  const box = page.getByRole("option", { name: "Field total: 391.20 GBP, extracted" });
  await expect(box).toHaveAttribute("aria-selected", "true");
  await expect(box).toBeInViewport();
  const detail = page.getByRole("region", { name: "The open field" });
  await expect(detail).toContainText("total in invoice.pdf");
  await expect(detail.locator(".fieldvalue")).toHaveText("391.20 GBP");

  // A records field opens with its rows, and each of its cells opens in turn.
  await cell(page, "invoice\\.pdf", "lines").click();
  await detail.locator('.cellbutton[data-path="lines/1/qty"]').click();
  await expect(page).toHaveURL(/field=lines%2F1%2Fqty$/);
  await expect(
    page.getByRole("option", { name: "Field lines/1/qty: 12, extracted" }),
  ).toBeAttached();
  await expect(cell(page, "invoice\\.pdf", "lines")).toHaveAttribute("aria-pressed", "true");

  // The address holds the open cell: the same page again after a reload.
  await page.reload();
  await expect(
    page.getByRole("option", { name: "Field lines/1/qty: 12, extracted" }),
  ).toBeAttached();
  await expect(detail.locator('.cellbutton[data-path="lines/1/qty"]')).toHaveAttribute(
    "aria-pressed",
    "true",
  );

  // The spec's text was kept with the run.
  await page.getByText("The spec as it was run").click();
  await expect(page.locator(".run-spec pre")).toContainText("name: Workshop invoice");
});

test("a run exports as CSV and as JSON, and is removed", async ({ page, request }) => {
  const invoice = await ready(request, "invoice");
  const run = await ran(request, spec("invoice"), [invoice], "To export");
  await page.goto(`/runs/${run}`);
  await expect(page.getByRole("heading", { level: 1 })).toContainText("To export");

  const csv = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export CSV" }).click();
  const file = await csv;
  expect(file.suggestedFilename()).toBe(`janus-run-${run.slice(0, 12)}.csv`);
  const rows = readFileSync(await file.path(), "utf8").split("\r\n");
  expect(rows[0]).toContain("run,started,spec,spec_name,document,document_name,layer,field,status");
  expect(rows.filter((row) => row.includes(",total,extracted,"))).toHaveLength(1);
  await expect(announcer(page)).toHaveText(
    `The run was exported as janus-run-${run.slice(0, 12)}.csv`,
  );

  const json = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export JSON" }).click();
  const body = JSON.parse(readFileSync(await (await json).path(), "utf8")) as {
    run: string;
    spec: { name: string; text: string };
    documents: { document: string; fields: { path: string; page: number; boxes: unknown[] }[] }[];
  };
  expect(body.run).toBe(run);
  expect(body.spec.text).toBe(spec("invoice"));
  const total = body.documents[0]!.fields.find((f) => f.path === "total")!;
  expect(body.documents[0]!.document).toBe(invoice);
  expect(total.page).toBe(1);
  expect(total.boxes).toHaveLength(1);

  // Removing asks first. "Keep" leaves the run.
  await page.getByRole("button", { name: "Remove the run" }).click();
  await expect(page.getByText("Remove this run and what it read?")).toBeVisible();
  await page.getByRole("button", { name: "Keep", exact: true }).click();
  await page.getByRole("button", { name: "Remove the run" }).click();
  await page.getByRole("button", { name: "Remove", exact: true }).click();
  await expect(page).toHaveURL(/\/runs$/);
  expect((await request.get(`/api/runs/${run}`)).status()).toBe(404);
});

// How far a run is comes from the server. Here the server's answers are written by the test,
// so each state is on screen for as long as the test looks at it. That the server reads one
// document after the other and stops between two is tested with the server.
test("a run shows each document's progress, is stopped, and goes on after a reload", async ({
  page,
  request,
}) => {
  const invoice = await ready(request, "invoice");
  const order = await ready(request, "purchase-order");
  const parts = await ready(request, "parts-list");
  const run = await ran(request, "fields:\n  number: { label: Invoice No. }\n", [
    invoice,
    order,
    parts,
  ]);
  const real = (await (await request.get(`/api/runs/${run}`)).json()) as {
    run: { status: string; documents: { id: string; status: string }[] };
    results: Record<string, unknown[]>;
  };
  const at = (status: string, states: string[]) => ({
    ...real,
    run: {
      ...real.run,
      status,
      documents: real.run.documents.map((d, i) => ({ ...d, status: states[i]! })),
    },
    results: Object.fromEntries(
      real.run.documents.map((d, i) => [d.id, states[i] === "done" ? real.results[d.id]! : []]),
    ),
  });
  let now = at("running", ["done", "running", "waiting"]);
  let stops = 0;
  await page.route(`**/api/runs/${run}`, (route: Route) => route.fulfill({ json: now }));
  await page.route(`**/api/runs/${run}/stop`, (route: Route) => {
    stops += 1;
    now = at("stopped", ["done", "done", "waiting"]);
    return route.fulfill({ json: now.run });
  });

  await page.goto(`/runs/${run}`);
  const main = page.getByRole("region", { name: "The run" });
  await expect(main).toContainText("Running, 1 of 3 documents");
  await expect(main.getByRole("progressbar", { name: "Documents read" })).toHaveAttribute(
    "value",
    "1",
  );
  const rows = grid(page).getByRole("row");
  await expect(rows.nth(1)).toContainText("Read");
  await expect(rows.nth(2)).toContainText("Reading");
  await expect(rows.nth(3)).toContainText("Waiting");
  // A document that is done can be opened while the others are read.
  await expect(cell(page, "invoice\\.pdf", "number")).toHaveText("LC-2026-0318");
  await expect(rows.nth(3).getByRole("button")).toHaveCount(0);

  // The page asks again while the run is going: the next document ends on its own.
  now = at("running", ["done", "done", "running"]);
  await expect(main).toContainText("Running, 2 of 3 documents");
  await expect(rows.nth(3)).toContainText("Reading");

  // After a reload the run is still shown as it is.
  await page.reload();
  await expect(main).toContainText("Running, 2 of 3 documents");

  // Stop: the run reads no further document, and says where it stopped.
  now = at("running", ["done", "running", "waiting"]);
  await expect(main).toContainText("Running, 1 of 3 documents");
  await main.getByRole("button", { name: "Stop the run" }).click();
  await expect(main).toContainText("Stopped after 2 of 3 documents");
  expect(stops).toBe(1);
  await expect(rows.nth(3)).toContainText("Not read: the run was stopped");
  await expect(main.getByRole("button", { name: "Stop the run" })).toHaveCount(0);
  await expect(main.getByRole("progressbar")).toHaveCount(0);
  await expect(announcer(page)).toHaveText(
    "Stopped after 2 of 3 documents: 1 extracted, 2 missing",
  );
});

test("a document the run failed on says why in its row", async ({ page, request }) => {
  const invoice = await ready(request, "invoice");
  const run = await ran(request, "fields:\n  number: { label: Invoice No. }\n", [invoice]);
  const real = (await (await request.get(`/api/runs/${run}`)).json()) as {
    run: { documents: object[] };
    results: Record<string, unknown[]>;
  };
  const gone = "0".repeat(64);
  const failed = {
    id: gone,
    name: "gone.pdf",
    status: "failed",
    error: "the document was removed",
    counts: {},
  };
  await page.route(`**/api/runs/${run}`, (route: Route) =>
    route.fulfill({
      json: {
        ...real,
        run: { ...real.run, documents: [...real.run.documents, failed] },
        results: { ...real.results, [gone]: [] },
      },
    }),
  );
  await page.goto(`/runs/${run}`);
  const row = grid(page).getByRole("row", { name: /^gone\.pdf/ });
  await expect(row).toContainText("Failed: the document was removed");
  await expect(row.getByRole("button")).toHaveCount(0);
});

test("the runs are listed newest first, and two of them are chosen for comparing", async ({
  page,
  request,
}) => {
  await noRuns(request);
  await page.goto("/runs");
  await expect(page).toHaveTitle("Runs · Janus workbench");
  await expect(page.getByRole("heading", { name: "No runs yet" })).toBeVisible();

  const invoice = await ready(request, "invoice");
  const order = await ready(request, "purchase-order");
  const first = await ran(request, spec("invoice"), [invoice], "First spec");
  const second = await ran(request, spec("invoice"), [invoice, order], "Second spec");
  await page.reload();
  const table = page.getByRole("table", { name: /^Runs/ });
  const rows = table.getByRole("row");
  await expect(rows).toHaveCount(3);
  await expect(rows.nth(1)).toContainText("Second spec");
  await expect(rows.nth(2)).toContainText("First spec");
  await expect(rows.nth(2)).toContainText("8 extracted");
  await expect(rows.nth(2)).toContainText("Done");
  await expect(rows.nth(1).locator(".tag")).toContainText(["extracted", "missing"]);
  await expect(rows.nth(1).getByRole("cell").nth(2)).toHaveText("2");

  // The workbench's two lists are a named navigation, and the open one is marked.
  const places = page.getByRole("navigation", { name: "The workbench" });
  await expect(places.getByRole("link", { name: "Runs" })).toHaveAttribute("aria-current", "page");

  // Two runs are chosen with their checkboxes. The earlier one is run A.
  const compare = page.getByRole("link", { name: "Compare the two chosen" });
  await expect(compare).toHaveCount(0);
  await expect(page.getByText("Choose two runs to compare them.")).toBeVisible();
  await rows.nth(1).getByRole("checkbox").check();
  await expect(page.getByText("Choose one more run.")).toBeVisible();
  await rows.nth(2).getByRole("checkbox").check();
  await expect(compare).toHaveAttribute("href", `/compare/${first}/${second}`);

  // A run opens from its start time.
  await rows.nth(2).getByRole("link").click();
  await expect(page).toHaveURL(new RegExp(`/runs/${first}$`));
  await page.goBack();

  // Removing asks first, says so, and keeps the keyboard in the list.
  await rows
    .nth(1)
    .getByRole("button", { name: /^Remove the run of Second spec/ })
    .click();
  await page.getByRole("button", { name: /^Yes, remove the run/ }).click();
  await expect(rows).toHaveCount(2);
  await expect(announcer(page)).toHaveText("Run removed");
  await expect(
    rows.nth(1).getByRole("button", { name: /^Remove the run of First spec/ }),
  ).toBeFocused();
});

test("the runs, a run and its cells with the keyboard", async ({ page, request }) => {
  await noRuns(request);
  const invoice = await ready(request, "invoice");
  const order = await ready(request, "purchase-order");
  const first = await ran(request, spec("invoice"), [invoice, order], "Keyboard A");
  const second = await ran(request, spec("invoice"), [invoice], "Keyboard B");
  await page.goto("/");
  const places = page.getByRole("navigation", { name: "The workbench" });
  await tabTo(page, places.getByRole("link", { name: "Runs" }));
  await page.keyboard.press("Enter");
  await expect(page.getByRole("main")).toBeFocused();
  await expect(page.getByRole("heading", { level: 1, name: "Runs" })).toBeVisible();

  // "c" with fewer than two runs chosen says what is missing.
  await page.keyboard.press("c");
  await expect(announcer(page)).toHaveText("Choose two runs to compare");
  const table = page.getByRole("table", { name: /^Runs/ });
  const boxes = table.getByRole("checkbox");
  await tabTo(page, boxes.nth(0));
  await page.keyboard.press("Space");
  await tabTo(page, boxes.nth(1));
  await page.keyboard.press("Space");
  await page.keyboard.press("c");
  await expect(page).toHaveURL(new RegExp(`/compare/${first}/${second}$`));
  await expect(page.getByRole("main")).toBeFocused();
  await page.goBack();

  // Open the earlier run and go through the fields that are not extracted.
  await tabTo(page, table.getByRole("row").nth(2).getByRole("link"));
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Keyboard A");
  await page.keyboard.press("n");
  const open = grid(page).locator('.cellbutton[aria-pressed="true"]');
  await expect(open).toBeFocused();
  await expect(open).toHaveAccessibleName(/^purchase-order\.pdf, .+, missing$/);
  const firstName = await open.getAttribute("aria-label");
  await expect(announcer(page)).toContainText("missing");
  await page.keyboard.press("n");
  await expect(open).not.toHaveAccessibleName(firstName!);
  await page.keyboard.press("p");
  await expect(open).toHaveAccessibleName(firstName!);

  // A cell is a button: Enter opens it, and the page with its box follows.
  await tabTo(page, cell(page, "invoice\\.pdf", "total"), true);
  await page.keyboard.press("Enter");
  await expect(announcer(page)).toHaveText("invoice.pdf, total: 391.20 GBP, extracted, page 1");
  const listbox = page.getByRole("listbox", { name: /^Page 1, 1 box/ });
  await tabTo(page, listbox);
  await expect(page.getByRole("option", { name: /^Field total/ })).toHaveAttribute(
    "data-active",
    "true",
  );

  // The sheet lists this screen's keys.
  await page.keyboard.press("?");
  const help = page.getByRole("dialog", { name: "Keyboard shortcuts" });
  await expect(help).toContainText("Next field that is not extracted");
  await expect(help).toContainText("Previous field that is not extracted");
  await page.keyboard.press("Escape");
  await expect(listbox).toBeFocused();
});
