// Screenshots of the reference comparison, start-run dialog from Runs, stopped-run resume, and
// engine selector, in both themes and at 1280x800 and 900x700. Taken only when JANUS_SHOTS is set.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

import { ran, ready, spec } from "./examples.ts";

const OUT = process.env["JANUS_SHOTS"];

test.skip(OUT === undefined, "JANUS_SHOTS is not set");

for (const theme of ["light", "dark"] as const) {
  for (const [width, height] of [
    [1280, 800],
    [900, 700],
  ] as const) {
    test.describe(`${theme}, ${width}x${height}`, () => {
      test.use({ colorScheme: theme, viewport: { width, height } });
      const shot = async (page: Page, name: string) => {
        mkdirSync(OUT!, { recursive: true });
        await page.screenshot({ path: join(OUT!, `${name}-${theme}-${width}x${height}.png`) });
      };
      const loaded = async (page: Page) => {
        const image = page.locator('[data-page="1"] img');
        await expect(image).toHaveAttribute("data-loaded", "true");
        await expect(image).toHaveCSS("opacity", "1");
      };

      test("new workbench screens", async ({ page, request }) => {
        const invoice = await ready(request, "invoice");
        const order = await ready(request, "purchase-order");
        await request.put("/api/specs/Workshop%20invoice", {
          data: { text: spec("invoice") },
        });
        const run = await ran(request, spec("invoice"), [invoice], "Workshop invoice");

        // 1. Documents with Engine selector.
        await page.goto("/");
        await expect(page.getByRole("table", { name: /^Documents/ })).toBeVisible();
        await shot(page, "01-documents-engine");

        // 2. Runs with Start a run dialog open.
        await page.goto("/runs");
        await expect(page.getByRole("table", { name: /^Runs/ })).toBeVisible();
        await page.getByRole("button", { name: "New run" }).click();
        await expect(page.getByRole("dialog", { name: "Start a run" })).toBeVisible();
        await shot(page, "02-runs-start-dialog");

        // 3. Reference view form.
        await page.goto(`/runs/${run}?view=reference`);
        await expect(page.getByTestId("reference-form")).toBeVisible();
        await shot(page, "03-run-reference-form");

        // 4. Reference view results with check anchor open on page.
        await request.put(`/api/runs/${run}/reference`, {
          data: {
            document: invoice,
            reference: [
              "number: LC-2026-0318",
              "date: 2026-05-14",
              "customer: Tern Street Riders",
              "total:",
              "  amount: '391.25'",
              "  currency: GBP",
              "extra_field: 42",
            ].join("\n"),
            rules: "customer: { casefold: true }\n",
          },
        });
        await page.goto(`/runs/${run}?view=reference&doc=${invoice}&field=total%2Famount`);
        await expect(
          page.getByRole("option", { name: "Check total/amount: mismatch" }),
        ).toBeVisible();
        await loaded(page);
        await shot(page, "04-run-reference-checks");

        // 5. Stopped run with Continue the run button.
        const multiRun = await ran(request, spec("invoice"), [invoice, order], "Stopped batch");
        const multiData = await (await request.get(`/api/runs/${multiRun}`)).json();
        await page.route(`**/api/runs/${multiRun}?since=*`, async (route) => {
          await route.fulfill({
            json: {
              ...multiData,
              run: { ...multiData.run, status: "stopped", ended: 1, rev: 2 },
              documents: [
                { ...multiData.documents[0], status: "done", rev: 2 },
                { ...multiData.documents[1], status: "waiting", rev: 0, seconds: null, counts: {} },
              ],
              results: { [invoice]: multiData.results[invoice] },
            },
          });
        });
        await page.goto(`/runs/${multiRun}`);
        await expect(page.getByRole("button", { name: "Continue the run" })).toBeVisible();
        await shot(page, "05-run-stopped-continue");
      });
    });
  }
}
