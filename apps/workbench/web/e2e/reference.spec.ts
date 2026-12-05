// Reference data and rules comparison, starting a run from Runs with a saved spec, and
// continuing a stopped run.
import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";

import { ran, ready, spec } from "./examples.ts";
import { announcer } from "./steps.ts";

test("reference data and rules compare a run and open check anchors on the page", async ({
  page,
  request,
}) => {
  const invoice = await ready(request, "invoice");
  const run = await ran(request, spec("invoice"), [invoice], "Invoice reference test");

  await page.goto(`/runs/${run}`);
  await page
    .getByRole("navigation", { name: "Views of this run" })
    .getByRole("link", { name: /^Reference/ })
    .click();
  await expect(page).toHaveURL(new RegExp(`/runs/${run}\\?view=reference$`));
  await expect(page.getByTestId("reference-form")).toBeVisible();

  // Paste YAML reference with a match, a mismatch, a casefold mismatch and a missing path.
  const yamlRef = [
    "number: LC-2026-0318",
    "customer: tern street riders",
    "total:",
    "  amount: '391.25'",
    "  currency: GBP",
    "extra_field: 42",
  ].join("\n");
  await page.getByLabel("Reference data (JSON or YAML)").fill(yamlRef);
  await page.getByRole("button", { name: "Compare with reference" }).click();

  // Summary counts and table appear.
  const refPanel = page.getByRole("region", { name: "Reference comparison" });
  await expect(refPanel).toContainText("2 match");
  await expect(refPanel).toContainText("2 mismatch");
  await expect(refPanel).toContainText("1 not_extracted");

  // Clicking a check opens the document page highlighted at its anchor.
  await refPanel.getByRole("button", { name: /^invoice\.pdf, total\/amount: mismatch/ }).click();
  await expect(page).toHaveURL(
    new RegExp(`/runs/${run}\\?view=reference&doc=${invoice}&field=total%2Famount$`),
  );
  const box = page.getByRole("option", { name: "Check total/amount: mismatch" });
  await expect(box).toHaveAttribute("aria-selected", "true");
  await expect(box).toBeInViewport();

  // Apply rules (tolerance + casefold) and see both mismatches become matches.
  await page.getByRole("button", { name: "Add or edit reference" }).click();
  await page
    .getByLabel("Rules (optional, YAML or JSON)")
    .fill("customer: { casefold: true }\ntotal/amount: { tolerance: 0.10 }\n");
  await page.getByRole("button", { name: "Compare with reference" }).click();
  await expect(refPanel).toContainText("4 match");
  await expect(refPanel).toContainText("1 not_extracted");
  await expect(refPanel).not.toContainText("mismatch");

  // Filter to mismatches and missing only.
  await page.getByRole("checkbox", { name: "Mismatches and missing only" }).check();
  await expect(refPanel.locator("tbody tr")).toHaveCount(1);
  await expect(refPanel.locator("tbody")).toContainText("extra_field");

  // Export checks as CSV.
  const csvWait = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export checks CSV" }).click();
  const csvFile = await csvWait;
  expect(csvFile.suggestedFilename()).toBe(`janus-checks-${run.slice(0, 12)}.csv`);
  const csvText = readFileSync(await csvFile.path(), "utf8");
  expect(csvText).toContain("total/amount,match");

  // Clear reference data.
  await page.getByRole("button", { name: "Clear reference" }).click();
  await page.getByRole("button", { name: "Clear", exact: true }).click();
  await expect(page.getByTestId("reference-form")).toBeVisible();
  await expect(announcer(page)).toHaveText("Reference data cleared");
});

test("starting a run directly from the Runs screen with a saved spec", async ({
  page,
  request,
}) => {
  const invoice = await ready(request, "invoice");
  const saved = await request.put("/api/specs/Saved%20invoice", {
    data: { text: spec("invoice") },
  });
  expect(saved.ok()).toBe(true);

  await page.goto("/runs");
  await page.getByRole("button", { name: "New run" }).click();
  const dialog = page.getByRole("dialog", { name: "Start a run" });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel("Saved spec").selectOption("Saved invoice");
  await dialog.getByRole("checkbox", { name: /^invoice\.pdf/ }).check();
  await dialog.getByRole("button", { name: "Start the run" }).click();

  await expect(page).toHaveURL(/\/runs\/[0-9a-f]{64}$/);
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Saved invoice");
  await expect(page.getByRole("region", { name: "The run" })).toContainText("Done");
  await expect(
    page.getByRole("button", { name: new RegExp(`^invoice\\.pdf, total: 391\\.20 GBP`) }),
  ).toBeVisible();
  expect(invoice).toMatch(/^[0-9a-f]{64}$/);
});

test("continuing a stopped run finishes the remaining documents", async ({ page, request }) => {
  const invoice = await ready(request, "invoice");
  const order = await ready(request, "purchase-order");

  // Stub a stopped run with one document done and one waiting, then let resume complete it.
  const realRun = await ran(request, spec("invoice"), [invoice, order], "Resume test");
  const realData = await (await request.get(`/api/runs/${realRun}`)).json();
  let resumed = false;

  await page.route(`**/api/runs/${realRun}**`, async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith("/resume") && route.request().method() === "POST") {
      resumed = true;
      await route.fulfill({ json: { ...realData.run, status: "running", ended: 1 } });
      return;
    }
    if (url.pathname === `/api/runs/${realRun}`) {
      if (!resumed) {
        await route.fulfill({
          json: {
            ...realData,
            run: { ...realData.run, status: "stopped", ended: 1, rev: 2 },
            documents: [
              { ...realData.documents[0], status: "done", rev: 2 },
              { ...realData.documents[1], status: "waiting", rev: 0, seconds: null, counts: {} },
            ],
            results: { [invoice]: realData.results[invoice] },
          },
        });
        return;
      }
      const since = Number(url.searchParams.get("since") ?? "0");
      await route.fulfill({
        json: {
          ...realData,
          run: { ...realData.run, status: "done", ended: 2, rev: 4 },
          spec_text: since === 0 ? realData.spec_text : null,
          documents:
            since >= 2
              ? [{ ...realData.documents[1], status: "done", rev: 4 }]
              : realData.documents,
          results: since >= 2 ? { [order]: realData.results[order] } : realData.results,
        },
      });
      return;
    }
    await route.continue();
  });

  await page.goto(`/runs/${realRun}`);
  await expect(page.getByRole("region", { name: "The run" })).toContainText(
    "Stopped after 1 of 2 documents",
  );
  await expect(page.getByRole("row", { name: /^purchase-order\.pdf/ })).toContainText(
    "Not read: the run was stopped",
  );

  await page.getByRole("button", { name: "Continue the run" }).click();
  await expect(page.getByRole("region", { name: "The run" })).toContainText("Done");
  await expect(page.getByRole("row", { name: /^purchase-order\.pdf/ })).toContainText("Read in");
  await expect(announcer(page)).toContainText("The run ended:");
});
