// An accessibility scan of every screen and dialog, in the light and the dark theme.
import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

import { ran, ready, spec } from "./examples.ts";
import { write } from "./steps.ts";

const OLD = '[data-stale="true"]';

// Zero violations, with one exception. What is drawn from an old answer is dimmed, and dimmed
// text may drop to 3:1 because a line beside it says that it is old. The scan asks 4.5:1 of all
// text, so inside an old answer the contrast rule is left out here. `contrast.test.ts` measures
// the dimmed colours against 3:1 instead.
const scan = async (page: Page) => {
  const current = await new AxeBuilder({ page }).exclude(OLD).analyze();
  const old =
    (await page.locator(OLD).count()) === 0
      ? []
      : (await new AxeBuilder({ page }).include(OLD).disableRules(["color-contrast"]).analyze())
          .violations;
  // What failed and where, in a form a person can read in the test's output.
  expect(
    [...current.violations, ...old].map((v) => ({
      rule: v.id,
      help: v.help,
      where: v.nodes.map((n) => n.target),
    })),
  ).toEqual([]);
};

for (const theme of ["light", "dark"] as const) {
  test.describe(`the ${theme} theme`, () => {
    test.use({ colorScheme: theme });
    // A scan of a page with every box drawn takes its time, most of all in Firefox.
    test.setTimeout(240_000);

    test("Documents", async ({ page, request }) => {
      await ready(request, "invoice");
      await page.goto("/");
      await expect(page.getByRole("row", { name: /invoice\.pdf/ })).toContainText("Ready");
      await scan(page);
      // With a failure on screen.
      await page
        .locator('input[type="file"]')
        .setInputFiles([
          { name: "notes.pdf", mimeType: "application/pdf", buffer: Buffer.from("a list") },
        ]);
      await expect(page.getByTestId("upload-failure")).toBeVisible();
      await scan(page);
    });

    // The one-page invoice: a page of the parts list has some thousand boxes with every layer
    // on, and the scan of it does not end in Firefox.
    test("Inspect, with every layer and a search", async ({ page, request }) => {
      const id = await ready(request, "invoice");
      await page.goto(`/d/${id}`);
      const side = page.getByRole("region", { name: "What Janus read" });
      await expect(side.getByRole("checkbox")).toHaveCount(5);
      for (const layer of await side.getByRole("checkbox").all()) await layer.check();
      await expect(page.getByRole("option", { name: /^Word: / }).first()).toBeAttached();
      await side.getByRole("searchbox", { name: "Find a phrase" }).fill("Total");
      await expect(side.locator(".find-status")).toContainText(/place/);
      await page.getByRole("listbox", { name: /^Page 1, / }).focus();
      await scan(page);

      // An old answer, dimmed and labelled.
      await page.route("**/inspect?find=fail*", (route) => route.abort("connectionrefused"));
      await side.getByRole("searchbox", { name: "Find a phrase" }).fill("fail");
      await expect(side.getByTestId("find-error")).toBeVisible();
      await scan(page);

      await page.getByRole("button", { name: "Keyboard shortcuts" }).click();
      await expect(page.getByRole("dialog", { name: "Keyboard shortcuts" })).toBeVisible();
      await scan(page);
    });

    test("Inspect, a document with tables", async ({ page, request }) => {
      const id = await ready(request, "parts-list");
      await page.goto(`/d/${id}`);
      const side = page.getByRole("region", { name: "What Janus read" });
      await side.locator(".tablecard-head").nth(1).click();
      await expect(page.getByRole("listbox", { name: /^Page 2, / })).toBeVisible();
      await scan(page);
    });

    test("Spec editor, with results and the saved specs", async ({ page, request }) => {
      const id = await ready(request, "invoice");
      const name = `Scan ${theme}`;
      await request.put(`/api/specs/${encodeURIComponent(name)}`, {
        data: { text: spec("invoice") },
      });
      await page.goto(`/d/${id}/spec`);
      await write(page, spec("invoice"));
      const results = page.getByRole("region", { name: "Results" });
      await expect(results).toContainText("8 fields extracted");
      await results.locator(".fieldrow").first().click();
      await scan(page);

      // A spec with a problem, and results that are for the earlier text.
      await write(page, "fields: [");
      await expect(page.getByTestId("spec-problem")).toBeVisible();
      await scan(page);

      await page.getByRole("button", { name: "Saved specs" }).click();
      const dialog = page.getByRole("dialog", { name: "Saved specs" });
      await dialog.getByRole("button", { name: `Delete ${name}` }).click();
      await scan(page);
      await request.delete(`/api/specs/${encodeURIComponent(name)}`);
    });

    test("Inspect, with a pick and its locators", async ({ page, request }) => {
      const id = await ready(request, "invoice");
      await page.goto(`/d/${id}`);
      const side = page.getByRole("region", { name: "What Janus read" });
      await side.getByRole("checkbox", { name: "Words" }).check();
      await page.getByRole("option", { name: "Word: Street", exact: true }).click();
      const panel = page.getByRole("region", { name: "Locate" });
      await expect(panel.locator(".offer")).toHaveCount(1);
      await expect(panel.locator(".related-pick")).toHaveCount(1);
      await scan(page);
      await panel.locator(".related-pick").click();
      await expect(panel.locator(".offer")).toHaveCount(2);
      await panel.getByRole("button", { name: /^Copy the locator: the value/ }).click();
      await scan(page);

      // A pick that failed, over the locators of the earlier one.
      await page.route("**/pick", (route) => route.abort("connectionrefused"));
      await page.getByRole("option", { name: "Word: INVOICE", exact: true }).click();
      await expect(panel.getByTestId("locate-failure")).toBeVisible();
      await scan(page);
    });

    test("Spec editor, with a pick, the question and the run dialog", async ({ page, request }) => {
      const id = await ready(request, "invoice");
      const name = `Scan ask ${theme}`;
      await request.put(`/api/specs/${encodeURIComponent(name)}`, {
        data: { text: spec("invoice") },
      });
      await page.goto(`/d/${id}/spec`);
      await page.evaluate(() => localStorage.clear());
      await page.reload();
      await write(page, "fields:\n  total:");
      const tools = page.getByRole("group", { name: "Pick on the page" });
      await tools.getByRole("checkbox", { name: "Words" }).check();
      await page.getByRole("option", { name: "Word: £391.20", exact: true }).click();
      const panel = page.getByRole("region", { name: "Locate" });
      await panel
        .getByRole("button", { name: /^Insert into the field under the cursor: the value/ })
        .click();
      await expect(page.getByRole("region", { name: "Results" })).toContainText(
        "1 field extracted",
      );
      await scan(page);

      // A locator that could not be inserted, said beside it.
      await page.getByRole("textbox", { name: "Spec, in YAML" }).click();
      await page.keyboard.press("ControlOrMeta+Home");
      await panel
        .getByRole("button", { name: /^Insert into the field under the cursor: the value/ })
        .click();
      await expect(panel.getByRole("alert")).toBeVisible();
      await scan(page);

      // The question before a saved spec replaces unsaved text, and the drafts it leaves.
      await page.getByRole("button", { name: "Saved specs" }).click();
      const dialog = page.getByRole("dialog", { name: "Saved specs" });
      await dialog.getByRole("button", { name: `Open ${name}` }).click();
      await expect(page.getByTestId("ask-unsaved")).toBeVisible();
      await scan(page);
      await page.getByRole("button", { name: "Open, and keep my text as a draft" }).click();
      await page.getByRole("button", { name: "Saved specs" }).click();
      await expect(dialog.getByTestId("kept-draft")).toHaveCount(1);
      await scan(page);
      await page.keyboard.press("Escape");

      await page.getByRole("button", { name: "Run on documents" }).click();
      await expect(
        page.getByRole("dialog", { name: "Run on documents" }).getByRole("checkbox").first(),
      ).toBeVisible();
      await scan(page);
      await request.delete(`/api/specs/${encodeURIComponent(name)}`);
    });

    test("Runs, a run and a comparison", async ({ page, request }) => {
      const invoice = await ready(request, "invoice");
      const order = await ready(request, "purchase-order");
      const a = await ran(request, spec("invoice"), [invoice, order], `Scan A ${theme}`);
      const b = await ran(
        request,
        spec("invoice").replace("label: Customer", "label: Custmer").replace("type: date }", "}"),
        [invoice],
        `Scan B ${theme}`,
      );
      await page.goto("/runs");
      const table = page.getByRole("table", { name: /^Runs/ });
      await expect(table).toContainText(`Scan A ${theme}`);
      await table.getByRole("checkbox").nth(0).check();
      await table.getByRole("checkbox").nth(1).check();
      await table
        .getByRole("button", { name: /^Remove the run/ })
        .first()
        .click();
      await scan(page);

      // A run with a records field open, and its box on the page.
      await page.goto(`/runs/${a}?doc=${invoice}&field=lines%2F1%2Fqty`);
      await expect(page.getByRole("option", { name: /^Field lines\/1\/qty/ })).toBeVisible();
      await page.getByRole("button", { name: "Remove the run" }).click();
      await scan(page);

      // Reference comparison view on a run: form and results with a check open.
      await page.goto(`/runs/${a}?view=reference`);
      await expect(page.getByTestId("reference-form")).toBeVisible();
      await scan(page);
      await page.request.put(`/api/runs/${a}/reference`, {
        data: {
          document: invoice,
          reference: JSON.stringify({
            number: "LC-2026-0318",
            total: { amount: "391.25", currency: "GBP" },
            missing_field: "x",
          }),
        },
      });
      await page.goto(`/runs/${a}?view=reference&doc=${invoice}&field=total%2Famount`);
      await expect(page.getByRole("option", { name: /^Check total\/amount:/ })).toBeVisible();
      await scan(page);

      // A comparison with a cell open and both readings on the page.
      await page.goto(`/compare/${a}/${b}?doc=${invoice}&field=date`);
      await expect(page.getByRole("option", { name: /^Run B, date/ })).toBeVisible();
      await scan(page);
      await page.getByRole("checkbox", { name: "Changed only" }).check();
      await scan(page);

      await page.getByRole("button", { name: "Keyboard shortcuts" }).click();
      await expect(page.getByRole("dialog", { name: "Keyboard shortcuts" })).toBeVisible();
      await scan(page);
    });

    test("Runs, with none and with a failure", async ({ page }) => {
      await page.route("**/api/runs", (route) => route.fulfill({ json: [] }));
      await page.goto("/runs");
      await expect(page.getByRole("heading", { name: "No runs yet" })).toBeVisible();
      await scan(page);
      await page.unroute("**/api/runs");
      await page.route("**/api/runs", (route) => route.abort("connectionrefused"));
      await page.reload();
      await expect(page.getByTestId("runs-failure")).toBeVisible();
      await scan(page);
    });
  });
}
