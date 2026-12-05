// Pictures of every state that click to locate, runs and compare added, and of the changed
// spec editor, in both themes and at two widths, for a person to look at. They are taken only
// when JANUS_SHOTS names a directory.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { Page, Route } from "@playwright/test";

import { noRuns, ran, ready, runAt, runUrl, spec } from "./examples.ts";
import type { RunAnswer } from "./examples.ts";
import { write } from "./steps.ts";

const OUT = process.env["JANUS_SHOTS"];

test.skip(OUT === undefined, "JANUS_SHOTS is not set");

const A = spec("invoice");
const B = spec("invoice")
  .replace("label: Customer", "label: Custmer")
  .replace("date: { label: Date, type: date }", "date: { label: Date }")
  .replace("  total:", "  grand:");

for (const theme of ["light", "dark"] as const) {
  for (const width of [1280, 900]) {
    test.describe(`${theme}, ${width} wide`, () => {
      test.use({ colorScheme: theme, viewport: { width, height: 800 } });
      test.setTimeout(240_000);
      const shot = async (page: Page, name: string) => {
        mkdirSync(OUT!, { recursive: true });
        await page.screenshot({ path: join(OUT!, `${name}-${theme}-${width}.png`) });
      };
      // The image is there and has faded in.
      const loaded = async (page: Page) => {
        const image = page.locator('[data-page="1"] img');
        await expect(image).toHaveAttribute("data-loaded", "true");
        await expect(image).toHaveCSS("opacity", "1");
      };

      test("click to locate", async ({ page, request }) => {
        const invoice = await ready(request, "invoice");
        const order = await ready(request, "purchase-order");
        await page.goto(`/d/${invoice}`);
        const side = page.getByRole("region", { name: "What Janus read" });
        const panel = page.getByRole("region", { name: "Locate" });
        await loaded(page);
        await shot(page, "01-inspect-nothing-picked");

        await side.getByRole("checkbox", { name: "Words" }).check();
        await page.getByRole("option", { name: "Word: £391.20", exact: true }).click();
        await expect(panel.locator(".offer")).toHaveCount(2);
        await panel.getByRole("button", { name: /^Copy the locator: the value/ }).click();
        await shot(page, "02-inspect-word-picked-copied");

        await page.getByRole("option", { name: "Word: Street", exact: true }).click();
        await expect(panel.locator(".related-pick")).toHaveCount(1);
        await shot(page, "03-inspect-word-with-related");

        // A region, while it is dragged and once it is picked.
        const sheet = page.locator('.scroller-page[data-page="1"] .pageview');
        const box = (await sheet.boundingBox())!;
        const at = (x: number, y: number) =>
          [box.x + box.width * x, box.y + box.height * y] as const;
        await sheet.scrollIntoViewIfNeeded();
        await page.mouse.move(...at(0.63, 0.355));
        await page.mouse.down();
        await page.mouse.move(...at(0.8, 0.38), { steps: 4 });
        await page.mouse.move(...at(0.92, 0.407), { steps: 4 });
        await shot(page, "04-inspect-region-being-dragged");
        await page.mouse.up();
        await expect(panel.locator(".offer")).toHaveCount(1);
        await shot(page, "05-inspect-region-picked");

        await page.mouse.move(...at(0.45, 0.07));
        await page.mouse.down();
        await page.mouse.move(...at(0.7, 0.1), { steps: 4 });
        await page.mouse.up();
        await expect(panel.getByTestId("locate-empty")).toBeVisible();
        await shot(page, "06-inspect-region-without-words");

        // Widened with the keyboard: the band and the ring of the active box.
        const listbox = page.getByRole("listbox", { name: /^Page 1, / });
        await listbox.focus();
        await page.keyboard.press("Home");
        await page.keyboard.press("ArrowRight");
        await page.keyboard.press("Shift+ArrowRight");
        await page.keyboard.press("Shift+ArrowRight");
        await shot(page, "07-inspect-region-widened-by-keyboard");

        await page.route("**/pick", (route) => route.abort("connectionrefused"));
        await page.keyboard.press("Enter");
        await expect(panel.getByTestId("locate-failure")).toBeVisible();
        await shot(page, "08-inspect-pick-failed-over-earlier");
        await page.unroute("**/pick");

        await page.goto(`/d/${order}`);
        await side.getByRole("checkbox", { name: "Table cells" }).check();
        await page.getByRole("option", { name: "Cell, row 5, column 2 of p1t0: 2" }).click();
        await expect(panel.locator(".offer")).toHaveCount(4);
        await loaded(page);
        await shot(page, "09-inspect-cell-picked");

        // The spec editor.
        await page.goto(`/d/${invoice}/spec`);
        await page.evaluate(() => localStorage.clear());
        await page.reload();
        await write(page, "name: Picked\nfields:\n  number: { label: Invoice No. }\n  total:");
        await loaded(page);
        const tools = page.getByRole("group", { name: "Pick on the page" });
        await tools.getByRole("checkbox", { name: "Words" }).check();
        await page.getByRole("option", { name: "Word: £391.20", exact: true }).click();
        await expect(panel.locator(".offer")).toHaveCount(2);
        await shot(page, "10-spec-editor-word-picked");
        await panel
          .getByRole("button", { name: /^Insert into the field under the cursor: the value/ })
          .click();
        await expect(page.getByRole("region", { name: "Results" })).toContainText(
          "2 fields extracted",
        );
        await shot(page, "11-spec-editor-locator-inserted");
        await page.getByRole("textbox", { name: "Spec, in YAML" }).click();
        await page.keyboard.press("ControlOrMeta+Home");
        await panel
          .getByRole("button", { name: /^Insert into the field under the cursor: the value/ })
          .click();
        await expect(panel.getByRole("alert")).toBeVisible();
        await shot(page, "12-spec-editor-locator-not-inserted");

        await page.route("**/pages/1", (route) => route.abort("connectionrefused"));
        await page.reload();
        await expect(page.getByTestId("layout-failure")).toBeVisible();
        await shot(page, "13-spec-editor-boxes-failed");
        await page.unroute("**/pages/1");
      });

      test("the spec editor's faults", async ({ page, request }) => {
        const invoice = await ready(request, "invoice");
        const name = `Shot ${theme} ${width}`;
        await request.put(`/api/specs/${encodeURIComponent(name)}`, { data: { text: A } });
        await page.goto(`/d/${invoice}/spec`);
        await page.evaluate(() => localStorage.clear());
        await page.reload();

        // An error at the end of the text, marked on the last line that holds something.
        await write(
          page,
          "name: Broken\nfields:\n  number: { label: Invoice No. }\n  total: [\n\n",
        );
        await expect(page.getByTestId("spec-problem")).toBeVisible();
        await loaded(page);
        await shot(page, "14-error-at-the-end-of-the-text");
        await write(page, "name: Broken: twice\nfields:\n  number: { label: Invoice No. }\n");
        await expect(page.getByTestId("spec-problem")).toContainText("Line 1");
        await shot(page, "15-error-on-the-first-line");

        const fields = Array.from({ length: 60 }, (_, i) => `  field_${i}: { label: Label ${i} }`);
        await write(
          page,
          ["name: Long", "fields:", ...fields, "  broken: { labl: x }", ""].join("\n"),
        );
        await expect(page.getByTestId("spec-problem")).toContainText("Line 63");
        await page.keyboard.press("ControlOrMeta+Home");
        await page.getByRole("button", { name: "Go to line 63" }).click();
        await shot(page, "16-error-line-gone-to");

        // The question before a saved spec replaces unsaved text.
        await write(page, "name: Mine\nfields:\n  customer: { label: Customer }\n");
        await page.getByRole("textbox", { name: "Spec name" }).fill("Mine");
        await page.getByRole("button", { name: "Saved specs" }).click();
        const dialog = page.getByRole("dialog", { name: "Saved specs" });
        await dialog.getByRole("button", { name: `Open ${name}` }).click();
        await expect(page.getByTestId("ask-unsaved")).toBeVisible();
        await shot(page, "17-open-over-unsaved-text-asks");
        await page.getByRole("button", { name: "Open, and keep my text as a draft" }).click();
        await expect(page.locator(".spec-foot")).toContainText("kept as a draft");
        await shot(page, "18-opened-and-text-kept");
        await page.getByRole("button", { name: "Saved specs" }).click();
        await dialog
          .getByTestId("kept-draft")
          .getByRole("button", { name: /^Delete the draft/ })
          .click();
        await shot(page, "19-drafts-kept-in-the-list");
        await page.keyboard.press("Escape");

        // Starting a run.
        await page.getByRole("button", { name: "Run on documents" }).click();
        const run = page.getByRole("dialog", { name: "Run on documents" });
        await expect(run.getByRole("checkbox").first()).toBeVisible();
        await shot(page, "20-run-dialog");
        await page.route("**/api/runs", (route) => route.abort("connectionrefused"));
        await run.getByRole("button", { name: "Start the run" }).click();
        await expect(run.getByTestId("start-failure")).toBeVisible();
        await shot(page, "21-run-dialog-start-failed");
        await page.unroute("**/api/runs");
        await page.route("**/api/runs", (route) =>
          route.fulfill({
            json: { problem: { message: "total: unknown key labl", line: 4 }, run: null },
          }),
        );
        await run.getByRole("button", { name: "Start the run" }).click();
        await expect(run.getByTestId("run-problem")).toBeVisible();
        await shot(page, "22-run-dialog-spec-does-not-load");
        await request.delete(`/api/specs/${encodeURIComponent(name)}`);
      });

      test("unsaved text, wide tables and the page beside a cell", async ({
        page,
        context,
        request,
      }) => {
        const invoice = await ready(request, "invoice");
        const order = await ready(request, "purchase-order");
        const parts = await ready(request, "parts-list");

        // Two tabs with different text: the bar that keeps both.
        await page.goto(`/d/${invoice}/spec`);
        await page.evaluate(() => localStorage.clear());
        await page.reload();
        const other = await context.newPage();
        await other.goto(`/d/${invoice}/spec`);
        await write(other, "name: From the other tab\n");
        await expect(page.getByTestId("other-tab")).toBeVisible();
        await write(page, A);
        await expect(page.getByRole("region", { name: "Results" })).toContainText(
          "8 fields extracted",
        );
        await loaded(page);
        await shot(page, "40-editor-two-tabs-both-texts-kept");
        await page.getByRole("button", { name: "Keep this text" }).click();
        await other.close();

        // Storage that refuses: the line above the editor. The browser then asks before the
        // page is left, and this test lets it leave.
        page.on("dialog", (dialog) => void dialog.accept());
        await page.evaluate(() => {
          Storage.prototype.setItem = () => {
            throw new DOMException("full", "QuotaExceededError");
          };
        });
        await write(page, `${A}# not stored\n`);
        await expect(page.getByTestId("unstored")).toBeVisible();
        await shot(page, "41-editor-text-not-stored");
        await page.evaluate(() => localStorage.clear());

        // The label of a word, among the words.
        await page.goto(`/d/${invoice}`);
        await page
          .getByRole("region", { name: "What Janus read" })
          .getByRole("checkbox", { name: "Words" })
          .check();
        await loaded(page);
        await page.getByRole("option", { name: "Word: Yard,", exact: true }).hover();
        await expect(page.locator(".pageview-label")).toBeVisible();
        await shot(page, "42-inspect-label-of-a-word-between-lines");
        await page.getByRole("option", { name: "Word: £391.20", exact: true }).hover();
        await shot(page, "43-inspect-label-of-a-word-at-the-right");

        // Wide tables: as they open, and scrolled sideways.
        await noRuns(request);
        const a = await ran(request, A, [invoice, order, parts], "Workshop invoice");
        const b = await ran(request, B, [invoice, order], "Workshop invoice, second try");
        const side = (wrap: string, left: number) =>
          page.locator(wrap).evaluate(async (element, to) => {
            element.querySelector(".sidescroll-box")!.scrollLeft = to;
            // The shadows follow the scroll event, a frame later.
            const frame = () => new Promise((done) => requestAnimationFrame(done));
            await frame();
            await frame();
            await frame();
          }, left);
        await page.goto("/runs");
        await expect(page.getByRole("table", { name: /^Runs/ }).getByRole("row")).toHaveCount(3);
        await shot(page, "44-runs-list");
        await side(".runs-wrap", 160);
        await shot(page, "45-runs-list-scrolled-sideways");

        await page.goto(`/runs/${a}`);
        await expect(page.getByRole("region", { name: "The run" })).toContainText("Done");
        await shot(page, "46-run-table");
        await side(".grid-wrap", 220);
        await shot(page, "47-run-table-scrolled-sideways");

        // A cell opened with a click: beside the table, or under it with the keyboard on it.
        await side(".grid-wrap", 0);
        await page.getByRole("button", { name: /^invoice\.pdf, total: / }).click();
        await expect(page.getByRole("option", { name: /^Field total/ })).toBeInViewport();
        await loaded(page);
        if (width > 900) await page.getByRole("option", { name: /^Field total/ }).hover();
        await expect(page.locator(".pageview-label")).toBeVisible();
        await shot(page, "48-run-cell-opened-with-its-label");
        if (width <= 900) {
          await page.getByRole("button", { name: "Back to the cell in the table" }).click();
          await shot(page, "49-run-back-at-the-cell");
        }

        await page.goto(`/compare/${a}/${b}`);
        await expect(page.getByTestId("compare-summary")).toBeVisible();
        await side(".grid-wrap", 200);
        await shot(page, "50-compare-table-scrolled-sideways");
        await side(".grid-wrap", 0);
        await page.getByRole("button", { name: /^invoice\.pdf, date: / }).click();
        await expect(page.getByRole("option", { name: /^Run B, date/ })).toBeInViewport();
        await loaded(page);
        if (width > 900) await page.getByRole("option", { name: /^Run B, date/ }).hover();
        await shot(page, "51-compare-cell-opened-with-its-label");
      });

      test("runs and compare", async ({ page, request }) => {
        await noRuns(request);
        await page.goto("/runs");
        await expect(page.getByRole("heading", { name: "No runs yet" })).toBeVisible();
        await shot(page, "23-runs-none");

        const invoice = await ready(request, "invoice");
        const order = await ready(request, "purchase-order");
        const parts = await ready(request, "parts-list");
        const a = await ran(request, A, [invoice, order, parts], "Workshop invoice");
        const b = await ran(request, B, [invoice, order], "Workshop invoice, second try");
        await ran(request, spec("parts-list"), [parts], "");

        // The list, with one run shown as going and one as stopped.
        const rows = (await (await request.get("/api/runs")).json()) as { id: string }[];
        const going = rows.map((row, i) =>
          i === 0
            ? { ...row, status: "running", ended: 0 }
            : i === 1
              ? { ...row, status: "stopped" }
              : row,
        );
        await page.route("**/api/runs", (route: Route) => route.fulfill({ json: going }));
        await page.reload();
        const table = page.getByRole("table", { name: /^Runs/ });
        await expect(table.getByRole("row")).toHaveCount(4);
        await table.getByRole("checkbox").nth(1).check();
        await table.getByRole("checkbox").nth(2).check();
        await table
          .getByRole("button", { name: /^Remove the run/ })
          .nth(1)
          .click();
        await shot(page, "24-runs-list-two-chosen-one-asked");
        await page.unroute("**/api/runs");
        await page.route("**/api/runs", (route) => route.abort("connectionrefused"));
        await table.getByRole("button", { name: "Keep", exact: true }).click();
        await page.unroute("**/api/runs");

        await page.route("**/api/runs", (route) => route.abort("connectionrefused"));
        await page.reload();
        await expect(page.getByTestId("runs-failure")).toBeVisible();
        await shot(page, "25-runs-list-failed");
        await page.unroute("**/api/runs");

        // A run: as it goes, with a cell open, with a record's cell open, and stopped.
        const real = (await (await request.get(`/api/runs/${a}`)).json()) as RunAnswer;
        const at = (status: string, states: string[]) => runAt(real, status, states);
        let now = at("running", ["done", "running", "waiting"]);
        await page.route(runUrl(a), (route: Route) => route.fulfill({ json: now }));
        await page.goto(`/runs/${a}`);
        await expect(page.getByRole("region", { name: "The run" })).toContainText(
          "Running, 1 of 3",
        );
        await shot(page, "26-run-in-progress");
        now = at("stopped", ["done", "done", "waiting"]);
        await expect(page.getByRole("region", { name: "The run" })).toContainText("Stopped after");
        await shot(page, "27-run-stopped");
        await page.unroute(runUrl(a));

        await page.goto(`/runs/${a}?doc=${invoice}&field=total`);
        await expect(page.getByRole("option", { name: /^Field total/ })).toBeVisible();
        await loaded(page);
        await shot(page, "28-run-cell-open");
        await page.goto(`/runs/${a}?doc=${invoice}&field=lines%2F1%2Fqty`);
        await expect(page.getByRole("option", { name: /^Field lines\/1\/qty/ })).toBeVisible();
        await loaded(page);
        await page.getByRole("region", { name: "The open field" }).scrollIntoViewIfNeeded();
        await shot(page, "29-run-record-cell-open");
        await page.goto(`/runs/${a}?doc=${order}&field=customer`);
        await expect(page.getByRole("region", { name: "The open field" })).toContainText("missing");
        await loaded(page);
        await page.getByText("The spec as it was run").click();
        await page.getByRole("button", { name: "Remove the run" }).click();
        await shot(page, "30-run-missing-field-spec-shown-remove-asked");

        await page.route("**/export*", (route) => route.abort("connectionrefused"));
        await page.getByRole("button", { name: "Export CSV" }).click();
        await expect(page.getByTestId("run-action-failure")).toBeVisible();
        await page.route("**/inspect", (route) => route.abort("connectionrefused"));
        await page.goto(`/runs/${a}?doc=${invoice}&field=total`);
        await expect(page.getByTestId("pages-failure")).toBeVisible();
        await page.getByRole("button", { name: "Export CSV" }).click();
        await expect(page.getByTestId("run-action-failure")).toBeVisible();
        await shot(page, "31-run-export-failed-pages-failed");
        await page.unroute("**/export*");
        await page.unroute("**/inspect");

        // Compare.
        await page.goto(`/compare/${a}/${b}`);
        await expect(page.getByTestId("compare-summary")).toBeVisible();
        await shot(page, "32-compare-all-cells");
        await page.goto(`/compare/${a}/${b}?doc=${invoice}&field=date`);
        await expect(page.getByRole("option", { name: /^Run B, date/ })).toBeVisible();
        await loaded(page);
        await shot(page, "33-compare-cell-open-two-readings");
        await page.getByRole("region", { name: "The open cell" }).scrollIntoViewIfNeeded();
        await shot(page, "34-compare-readings-and-not-compared");
        await page.getByRole("checkbox", { name: "Changed only" }).check();
        await page.getByRole("button", { name: /^invoice\.pdf, customer/ }).click();
        await loaded(page);
        await shot(page, "35-compare-changed-only-one-reading-has-no-place");

        // A change of place only: the two boxes side by side.
        await page.route(`**/api/compare/${a}/${a}`, async (route) => {
          const response = await route.fetch();
          const body = (await response.json()) as {
            documents: {
              cells: {
                path: string;
                change: string;
                b: { boxes: { x0: number; x1: number; y0: number; y1: number }[] };
              }[];
            }[];
            counts: Record<string, number>;
          };
          const total = body.documents[0]!.cells.find((c) => c.path === "total")!;
          total.change = "place";
          total.b.boxes = total.b.boxes.map((box) => ({
            ...box,
            x0: box.x0 - 18,
            x1: box.x1 - 18,
            y0: box.y0 + 5,
            y1: box.y1 + 5,
          }));
          body.counts = { ...body.counts, same: body.counts["same"]! - 1, place: 1 };
          await route.fulfill({ response, json: body });
        });
        await page.goto(`/compare/${a}/${a}?changed=1&doc=${invoice}&field=total`);
        await expect(page.getByRole("option", { name: /^Run B, total/ })).toBeVisible();
        await loaded(page);
        await shot(page, "36-compare-place-only");

        await page.keyboard.press("?");
        await expect(page.getByRole("dialog", { name: "Keyboard shortcuts" })).toBeVisible();
        await shot(page, "37-compare-shortcut-sheet");
        await page.keyboard.press("Escape");

        await page.route("**/api/compare/**", (route) => route.abort("connectionrefused"));
        await page.goto(`/compare/${b}/${a}`);
        await expect(page.getByTestId("compare-failure")).toBeVisible();
        await shot(page, "38-compare-failed");
      });
    });
  }
}
