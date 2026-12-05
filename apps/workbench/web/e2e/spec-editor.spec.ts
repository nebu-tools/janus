import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

import { ready, spec } from "./examples.ts";
import { write } from "./steps.ts";

test("a spec runs as it is typed and its fields point at the page", async ({ page, request }) => {
  const id = await ready(request, "invoice");
  await page.goto(`/d/${id}/spec`);
  const results = page.getByRole("region", { name: "Results" });
  await expect(results).toContainText("Write a spec on the left");

  await write(page, spec("invoice"));
  await expect(results).toContainText("8 fields extracted");
  const total = results.locator('.fieldrow[data-path="total"]');
  await expect(total).toContainText("extracted");
  await expect(total).toContainText("391.20 GBP");
  await expect(results.locator('.cellbutton[data-path="lines/0/qty"]')).toHaveText("4");

  // Selecting a field draws its box strongly. Hovering the box names the field.
  await total.click();
  const box = page.locator('[data-box="total"]');
  await expect(box).toHaveAttribute("data-look", "strong");
  await box.hover();
  await expect(page.locator(".pageview-label")).toContainText("total: 391.20 GBP");

  // Clicking a box selects its field.
  await page.locator('[data-box="number"]').click();
  await expect(results.locator('.fieldrow[data-path="number"]')).toHaveAttribute(
    "aria-pressed",
    "true",
  );
});

test("a spec that does not load is marked on its line", async ({ page, request }) => {
  const id = await ready(request, "invoice");
  await page.goto(`/d/${id}/spec`);
  await write(page, "name: Broken\nfields:\n  total: { labl: Total due }\n");
  await expect(page.getByTestId("spec-problem").locator("p")).toHaveText(
    "Line 3: total: unknown key labl",
  );
  await expect(page.locator(".cm-lint-marker-error")).toHaveCount(1);

  await write(page, "name: Mended\nfields:\n  total: { label: Total due, type: money GBP }\n");
  await expect(page.getByTestId("spec-problem")).toHaveCount(0);
  await expect(page.getByRole("region", { name: "Results" })).toContainText("1 field extracted");
});

test("a slow answer for an older edit does not replace a newer one", async ({ page, request }) => {
  const id = await ready(request, "invoice");
  let held = 0;
  await page.route("**/extract", async (route) => {
    if (route.request().postData()?.includes("older")) {
      held += 1;
      await new Promise((r) => setTimeout(r, 2500));
    }
    await route.continue().catch(() => {});
  });
  await page.goto(`/d/${id}/spec`);
  const results = page.getByRole("region", { name: "Results" });

  await write(page, "name: older\nfields:\n  number: { label: Invoice No. }\n");
  await expect.poll(() => held).toBe(1);
  await write(page, "name: newer\nfields:\n  customer: { label: Customer }\n");
  await expect(results.locator('.fieldrow[data-path="customer"]')).toContainText(
    "Tern Street Riders",
  );
  await page.waitForTimeout(3000);
  await expect(results.locator('.fieldrow[data-path="customer"]')).toBeVisible();
  await expect(results.locator('.fieldrow[data-path="number"]')).toHaveCount(0);
});

test("a spec is saved under a name and opened again", async ({ page, request }) => {
  const id = await ready(request, "purchase-order");
  await page.goto(`/d/${id}/spec`);
  await write(page, spec("purchase-order"));
  await page.getByRole("textbox", { name: "Spec name" }).fill("Purchase order");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.locator(".spec-foot")).toContainText("Saved");

  await page.reload();
  await expect(page.getByRole("region", { name: "Results" })).toContainText(
    "Write a spec on the left",
  );
  await page.getByRole("button", { name: "Saved specs" }).click();
  await page
    .getByRole("dialog", { name: "Saved specs" })
    .getByRole("button", { name: "Open Purchase order" })
    .click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByRole("textbox", { name: "Spec, in YAML" })).toContainText("fitting_days");
  await expect(page.getByRole("region", { name: "Results" })).toContainText("fields extracted");
});

test("old results are never shown as current while a newer edit runs", async ({
  page,
  request,
}) => {
  const id = await ready(request, "invoice");
  let held = 0;
  await page.route("**/extract", async (route) => {
    if (route.request().postData()?.includes("slow")) {
      held += 1;
      await new Promise((r) => setTimeout(r, 2500));
    }
    await route.continue().catch(() => {});
  });
  await page.goto(`/d/${id}/spec`);
  const results = page.getByRole("region", { name: "Results" });
  const list = results.locator(".fields");

  await write(page, "name: first\nfields:\n  number: { label: Invoice No. }\n");
  await expect(list).toHaveAttribute("data-stale", "false");
  await expect(results.locator('.fieldrow[data-path="number"]')).toBeVisible();

  await write(page, "name: slow\nfields:\n  customer: { label: Customer }\n");
  await expect(list).toHaveAttribute("data-stale", "true");
  await expect(results).toContainText("These results are for the earlier text.");
  await expect.poll(() => held).toBe(1);

  // From here on, note every set of fields the list shows as current.
  await page.evaluate(() => {
    const seen: string[] = [];
    (window as unknown as { seen: string[] }).seen = seen;
    const note = () => {
      const fields = document.querySelector(".fields");
      if (fields && fields.getAttribute("data-stale") !== "true") {
        const paths = [...fields.querySelectorAll(".fieldrow")].map((r) =>
          r.getAttribute("data-path"),
        );
        seen.push(paths.join(","));
      }
    };
    new MutationObserver(note).observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      characterData: true,
    });
  });

  // Typing while the slow request is out.
  await write(page, "name: newer\nfields:\n  total: { label: Total due, type: money GBP }\n");
  await expect(results.locator('.fieldrow[data-path="total"]')).toContainText("391.20 GBP");
  await expect(list).toHaveAttribute("data-stale", "false");
  await page.waitForTimeout(3000); // past the time the slow answer would have come
  const seen = await page.evaluate(() => (window as unknown as { seen: string[] }).seen);
  expect(new Set(seen)).toEqual(new Set(["total"]));
});

test("what was typed is kept per document until it is saved", async ({ page, request }) => {
  const invoice = await ready(request, "invoice");
  const order = await ready(request, "purchase-order");
  const editor = page.getByRole("textbox", { name: "Spec, in YAML" });
  const typed = "name: Unsaved\nfields:\n  number: { label: Invoice No. }\n";

  await page.goto(`/d/${invoice}/spec`);
  await write(page, typed);
  await page.getByRole("textbox", { name: "Spec name" }).fill("Kept draft");
  await page.reload();
  await expect(editor).toContainText("name: Unsaved");
  await expect(page.getByRole("textbox", { name: "Spec name" })).toHaveValue("Kept draft");

  await page.goto(`/d/${order}/spec`);
  await expect(page.getByRole("region", { name: "Results" })).toContainText(
    "Write a spec on the left",
  );

  await page.goto(`/d/${invoice}/spec`);
  await expect(editor).toContainText("name: Unsaved");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.locator(".spec-foot")).toContainText("Saved as Kept draft");
  await page.reload();
  await expect(page.getByRole("region", { name: "Results" })).toContainText(
    "Write a spec on the left",
  );
  await request.delete(`/api/specs/${encodeURIComponent("Kept draft")}`);
});

test("page boxes of an earlier text are dimmed with the list, while a run is out and after it failed", async ({
  page,
  request,
}) => {
  const id = await ready(request, "invoice");
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route("**/extract", async (route) => {
    const sent = route.request().postData() ?? "";
    if (sent.includes("slow")) {
      await held;
      await route.continue();
    } else if (sent.includes("refused")) {
      await route.fulfill({ status: 500, json: { detail: "the run broke" } });
    } else if (sent.includes("unreachable")) {
      await route.abort("connectionrefused");
    } else {
      await route.continue();
    }
  });
  await page.goto(`/d/${id}/spec`);
  const results = page.getByRole("region", { name: "Results" });
  const list = results.locator(".fields");
  const boxes = page.locator("[data-box]");
  const old = page.locator("[data-box][data-old]");
  const fields = (name: string) => `name: ${name}\nfields:\n  number: { label: Invoice No. }\n`;
  const current = async () => {
    await expect(list).toHaveAttribute("data-stale", "false");
    await expect(results).toContainText("1 field extracted");
    await expect(boxes).toHaveCount(1);
    await expect(old).toHaveCount(0);
    await expect(page.getByTestId("run-failure")).toHaveCount(0);
  };
  const dimmed = async () => {
    await expect(list).toHaveAttribute("data-stale", "true");
    await expect(results).toContainText("These results are for the earlier text.");
    await expect(results).not.toContainText("field extracted");
    await expect(boxes).toHaveCount(1);
    await expect(old).toHaveCount(1);
    const opacity = await old.evaluate((element) => Number(getComputedStyle(element).opacity));
    expect(opacity).toBeLessThan(0.8);
    await old.hover();
    await expect(page.locator(".pageview-label")).toContainText("for the earlier text");
  };

  await write(page, fields("first"));
  await current();

  await write(page, fields("slow"));
  await dimmed();
  await expect(results).toContainText("Running.");
  release();
  await current();

  await write(page, fields("refused"));
  await expect(page.getByTestId("run-failure").locator("p")).toHaveText(
    "The spec could not be run: the run broke",
  );
  await dimmed();
  await expect(results).not.toContainText("Running.");

  await write(page, fields("mended"));
  await current();

  await write(page, fields("unreachable"));
  await expect(page.getByTestId("run-failure").locator("p")).toHaveText(
    "The spec could not be run: the server did not answer",
  );
  await dimmed();

  // A spec that does not load leaves the last results dimmed too.
  await write(page, "name: broken\nfields:\n  number: { labl: Invoice No. }\n");
  await expect(page.getByTestId("spec-problem")).toBeVisible();
  await dimmed();
});

/** The number of the editor's line that carries the error mark, counted from 1, and how many
 * lines the editor has. */
const marked = async (page: Page) => {
  const lines = page.getByRole("textbox", { name: "Spec, in YAML" }).locator(".cm-line");
  const count = await lines.count();
  const at: number[] = [];
  for (let i = 0; i < count; i++) {
    if ((await lines.nth(i).locator(".cm-lintRange-error").count()) > 0) at.push(i + 1);
  }
  return { at, count };
};

const GOOD = "name: Lines\nfields:\n  number: { label: Invoice No. }\n";
// [what is wrong, the text, the line the error is on]
const BROKEN: readonly (readonly [string, string, number])[] = [
  ["on the first line", "name: Lines: twice\nfields:\n  number: { label: Invoice No. }\n", 1],
  [
    "on a line in the middle",
    "name: Lines\nfields:\n  number: { labl: Invoice No. }\n  total: { label: Total due }\n",
    3,
  ],
  ["on the last line, with no line break after it", `${GOOD}  total: { label: [ }`, 4],
  ["on the last line, with a line break after it", `${GOOD}  total: { label: [ }\n`, 4],
  ["at the end of the text", `${GOOD}  total: [`, 4],
  ["at the end of the text, after a line break", `${GOOD}  total: [\n`, 4],
  ["at the end of the text, after empty lines", `${GOOD}  total: [\n\n\n`, 4],
  ["in a text of one line", "fields: [", 1],
];

for (const [where, text, line] of BROKEN) {
  test(`an error ${where} is named and marked on a line the editor has`, async ({
    page,
    request,
  }) => {
    const id = await ready(request, "invoice");
    await page.goto(`/d/${id}/spec`);
    await write(page, text);
    const problem = page.getByTestId("spec-problem");
    await expect(problem.locator("p")).toContainText(new RegExp(`^Line ${line}: `));
    // The message names no other line than the one beside it.
    expect((await problem.locator("p").innerText()).match(/line \d+/gi)).toEqual([`Line ${line}`]);
    await expect.poll(async () => (await marked(page)).at).toEqual([line]);
    expect(line).toBeLessThanOrEqual((await marked(page)).count);
    await expect(problem.getByRole("button", { name: `Go to line ${line}` })).toBeVisible();
  });
}

test("the editor shows the line an error names, and goes to it", async ({ page, request }) => {
  const id = await ready(request, "invoice");
  const fields = Array.from({ length: 70 }, (_, i) => `  field_${i}: { label: Label ${i} }`);
  const long = ["name: Long", "fields:", ...fields, "  broken: { labl: Total due }", ""].join("\n");
  await request.put("/api/specs/Long%20and%20broken", { data: { text: long } });
  await page.goto(`/d/${id}/spec`);
  await page.evaluate(() => localStorage.clear());
  await page.reload();

  // Opened from the saved specs, the keyboard is not in the editor: the editor scrolls to the
  // line by itself.
  await page.getByRole("button", { name: "Saved specs" }).click();
  await page
    .getByRole("dialog", { name: "Saved specs" })
    .getByRole("button", { name: "Open Long and broken" })
    .click();
  const editor = page.getByRole("textbox", { name: "Spec, in YAML" });
  const problem = page.getByTestId("spec-problem");
  await expect(problem.locator("p")).toHaveText("Line 73: broken: unknown key labl");
  const line = editor.locator(".cm-line", { hasText: "broken: { labl" });
  await expect(line).toBeInViewport();
  await expect(line.locator(".cm-lintRange-error")).toBeVisible();

  // While a person types elsewhere, the view stays with them. The button goes to the line.
  await editor.click();
  await page.keyboard.press("ControlOrMeta+Home");
  await page.keyboard.type("# a note");
  await page.keyboard.press("Enter");
  await expect(problem.locator("p")).toHaveText("Line 74: broken: unknown key labl");
  await expect(editor.locator(".cm-line", { hasText: "# a note" })).toBeInViewport();
  await expect(line).not.toBeInViewport();
  await problem.getByRole("button", { name: "Go to line 74" }).click();
  await expect(line).toBeInViewport();
  await expect(editor).toBeFocused();
  await expect(line).toHaveClass(/cm-activeLine/);
  // The cursor is on the line: what is typed lands there.
  await page.keyboard.type(" # here");
  await expect(line).toContainText("{ labl: Total due } # here");
  await request.delete("/api/specs/Long%20and%20broken");
});
