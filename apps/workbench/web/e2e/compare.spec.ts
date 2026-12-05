// Compare: two runs side by side, cell by cell, with both readings drawn on the page.
import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

import { noRuns, ran, ready } from "./examples.ts";
import { announcer, scrollSide, sideScroll, tabTo } from "./steps.ts";

// Against A, B reads `number` and `total` the same, `date` as another value (text, not a
// date), `customer` with another status, and each has a field the other lacks.
const A = `fields:
  number: { label: Invoice No. }
  date: { label: Date, type: date }
  customer: { label: Customer }
  total: { label: Total due, type: money GBP }
  only_in_a: { label: Subtotal }
`;
const B = `fields:
  number: { label: Invoice No. }
  date: { label: Date }
  customer: { label: Custmer }
  total: { region: { page: 1, box: [433, 328, 469, 339] }, type: money GBP }
  only_in_b: { label: VAT (20%) }
`;

const grid = (page: Page) => page.getByRole("table", { name: /Each document both runs read/ });
const cell = (page: Page, field: string) =>
  grid(page).getByRole("button", { name: new RegExp(`^invoice\\.pdf, ${field}: `) });

test("two runs are compared cell by cell", async ({ page, request }) => {
  const invoice = await ready(request, "invoice");
  const order = await ready(request, "purchase-order");
  const a = await ran(request, A, [invoice, order], "Spec A");
  const b = await ran(request, B, [invoice], "Spec B");
  await page.goto(`/compare/${a}/${b}`);
  await expect(page).toHaveTitle("Compare · Janus workbench");
  const main = page.getByRole("region", { name: "The comparison" });

  // The two runs, the counts, and what each mark means.
  await expect(main.locator(".sides")).toContainText("Spec A");
  await expect(main.locator(".sides")).toContainText("Spec B");
  const said = "2 cells differ: 1 in value, 1 in status. 2 the same.";
  await expect(main.getByTestId("compare-summary")).toHaveText(said);
  await expect(announcer(page)).toHaveText(said);
  await expect(main.locator(".legend")).toContainText("status another status");
  await expect(main.locator(".legend")).toContainText(
    "place the same value, read from another place",
  );

  // Each cell says how it differs, in words and not in colour alone.
  await expect(grid(page).getByRole("columnheader")).toHaveText([
    "Document",
    "number",
    "date",
    "customer",
    "total",
  ]);
  await expect(cell(page, "number")).toHaveAccessibleName(
    "invoice.pdf, number: LC-2026-0318, extracted, the same",
  );
  await expect(cell(page, "date")).toHaveAccessibleName(
    "invoice.pdf, date: another value. Run A: 2026-05-14, extracted. Run B: 14 May 2026, extracted",
  );
  await expect(cell(page, "date").locator(".change")).toHaveText("value");
  await expect(cell(page, "date")).toContainText("A 2026-05-14");
  await expect(cell(page, "date")).toContainText("B 14 May 2026");
  await expect(cell(page, "customer").locator(".change")).toHaveText("status");
  await expect(cell(page, "customer")).toHaveAttribute("data-change", "status");
  await expect(cell(page, "total").locator(".change")).toHaveCount(0);

  // What cannot be compared is listed: the fields one run lacks and the document one did not read.
  const rest = page.getByRole("region", { name: "What is not compared" });
  await expect(rest.getByTestId("only-a")).toHaveText("Fields only run A has: only_in_a");
  await expect(rest.getByTestId("only-b")).toHaveText("Fields only run B has: only_in_b");
  await expect(rest.getByTestId("left-out")).toHaveText("purchase-order.pdf: it is not in run B");

  // A cell opens both readings on the page: A with a single border, B with a double one, each
  // with its letter.
  await cell(page, "date").click();
  await expect(announcer(page)).toHaveText(
    "invoice.pdf, date: another value. Run A: 2026-05-14, extracted. Run B: 14 May 2026, extracted",
  );
  const boxA = page.getByRole("option", { name: "Run A, date: 2026-05-14, extracted" });
  const boxB = page.getByRole("option", { name: "Run B, date: 14 May 2026, extracted" });
  await expect(boxA).toHaveAttribute("data-look", "strong");
  await expect(boxB).toHaveAttribute("data-look", "twin");
  await expect(boxA.locator(".pageview-tag")).toHaveText("A");
  await expect(boxB.locator(".pageview-tag")).toHaveText("B");
  await expect(boxA).toBeInViewport();
  expect(await boxB.evaluate((el) => getComputedStyle(el).borderTopStyle)).toBe("double");
  expect(await boxA.evaluate((el) => getComputedStyle(el).borderTopStyle)).toBe("solid");
  // A's letter stands above the box and B's hangs under it, so neither hides the other.
  const [tagA, tagB] = [
    (await boxA.locator(".pageview-tag").boundingBox())!,
    (await boxB.locator(".pageview-tag").boundingBox())!,
  ];
  expect(tagA.y + tagA.height).toBeLessThanOrEqual(tagB.y);
  const open = page.getByRole("region", { name: "The open cell" });
  await expect(open.getByTestId("reading-a")).toContainText("2026-05-14");
  await expect(open.getByTestId("reading-b")).toContainText("14 May 2026");
  await expect(open.getByTestId("reading-a")).toContainText("Page 1");

  // A reading with no place on the page draws one box, and says so.
  await cell(page, "customer").click();
  await expect(
    page.getByRole("option", { name: /^Run A, customer: Tern Street Riders/ }),
  ).toBeAttached();
  await expect(page.getByRole("option", { name: /^Run B, customer/ })).toHaveCount(0);
  await expect(open.getByTestId("reading-b")).toContainText("No place on a page");
  await expect(open.getByTestId("reading-b")).toContainText("missing");

  // "Changed only" leaves out what is the same, and the address holds the filter and the cell.
  await main.getByRole("checkbox", { name: "Changed only" }).check();
  await expect(page).toHaveURL(
    new RegExp(`/compare/${a}/${b}\\?changed=1&doc=${invoice}&field=customer$`),
  );
  await expect(grid(page).getByRole("columnheader")).toHaveText(["Document", "date", "customer"]);
  await expect(cell(page, "number")).toHaveCount(0);

  // The address can be handed on: another page opened at it shows the same.
  const other = await page.context().newPage();
  await other.goto(page.url());
  await expect(grid(other).getByRole("columnheader")).toHaveText(["Document", "date", "customer"]);
  await expect(other.getByRole("checkbox", { name: "Changed only" })).toBeChecked();
  await expect(cell(other, "customer")).toHaveAttribute("aria-pressed", "true");
  await expect(other.getByRole("option", { name: /^Run A, customer/ })).toBeAttached();
  await other.close();

  // Swapped, the sides and the fields only one run has change places.
  await main.getByRole("link", { name: "Swap A and B" }).click();
  await expect(page).toHaveURL(new RegExp(`/compare/${b}/${a}\\?changed=1$`));
  await expect(rest.getByTestId("only-a")).toHaveText("Fields only run A has: only_in_b");
  await expect(rest.getByTestId("left-out")).toHaveText("purchase-order.pdf: it is not in run A");
});

test("a value read from another box differs only in place", async ({ page, request }) => {
  const invoice = await ready(request, "invoice");
  const a = await ran(request, A, [invoice], "Place A");
  const b = await ran(request, A.replace("# x", ""), [invoice], "Place B");
  // No spec of the examples reads one value from two places, so the answer is changed on its
  // way: run B's box of `total` is moved a little to the right.
  await page.route(`**/api/compare/${a}/${b}`, async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as {
      documents: {
        cells: { path: string; change: string; b: { boxes: { x0: number; x1: number }[] } }[];
      }[];
      counts: Record<string, number>;
    };
    const total = body.documents[0]!.cells.find((c) => c.path === "total")!;
    total.change = "place";
    total.b.boxes = total.b.boxes.map((box) => ({ ...box, x0: box.x0 + 12, x1: box.x1 + 12 }));
    body.counts = { ...body.counts, same: body.counts["same"]! - 1, place: 1 };
    await route.fulfill({ response, json: body });
  });
  await page.goto(`/compare/${a}/${b}`);
  await expect(page.getByTestId("compare-summary")).toHaveText(
    "1 cell differs: 1 only in place. 4 the same.",
  );
  await expect(cell(page, "total").locator(".change")).toHaveText("place");
  await expect(cell(page, "total")).toHaveAccessibleName(/the same value, read from another place/);
  // The mark of a change of place has a dashed border: no other mark has one.
  expect(
    await cell(page, "total")
      .locator(".change")
      .evaluate((el) => getComputedStyle(el).borderTopStyle),
  ).toBe("dashed");
  await cell(page, "total").click();
  const boxA = (await page.getByRole("option", { name: /^Run A, total/ }).boundingBox())!;
  const boxB = (await page.getByRole("option", { name: /^Run B, total/ }).boundingBox())!;
  expect(boxB.x).toBeGreaterThan(boxA.x);
});

test("two runs that read the same say so, and the filter then shows nothing", async ({
  page,
  request,
}) => {
  const invoice = await ready(request, "invoice");
  const a = await ran(request, A, [invoice], "Same A");
  const b = await ran(request, `${A}# the same again\n`, [invoice], "Same B");
  await page.goto(`/compare/${a}/${b}?changed=1`);
  await expect(page.getByTestId("compare-summary")).toHaveText("All 5 cells are the same.");
  await expect(page.getByTestId("nothing-changed")).toHaveText(
    "No cell differs. Switch off Changed only to see every cell.",
  );
  await page.getByRole("checkbox", { name: "Changed only" }).uncheck();
  await expect(grid(page).getByRole("row")).toHaveCount(2);
  await expect(page).toHaveURL(new RegExp(`/compare/${a}/${b}$`));
});

test("compare with the keyboard, from the list of runs", async ({ page, request }) => {
  await noRuns(request);
  const invoice = await ready(request, "invoice");
  await ran(request, A, [invoice], "Keys A");
  await ran(request, B, [invoice], "Keys B");
  await page.goto("/runs");
  const boxes = page.getByRole("table", { name: /^Runs/ }).getByRole("checkbox");
  await tabTo(page, boxes.nth(0));
  await page.keyboard.press("Space");
  await tabTo(page, boxes.nth(1));
  await page.keyboard.press("Space");
  await tabTo(page, page.getByRole("link", { name: "Compare the two chosen" }), true);
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { level: 1, name: "Compare two runs" })).toBeVisible();
  await expect(page.getByTestId("compare-summary")).toBeVisible();
  await expect(page.getByRole("main")).toBeFocused();

  // "n" and "p" go through the cells that differ, and move the keyboard to them.
  await page.keyboard.press("n");
  await expect(cell(page, "date")).toBeFocused();
  await expect(cell(page, "date")).toHaveAttribute("aria-pressed", "true");
  await expect(announcer(page)).toContainText("invoice.pdf, date: another value.");
  await page.keyboard.press("n");
  await expect(cell(page, "customer")).toBeFocused();
  await page.keyboard.press("n");
  await expect(cell(page, "date")).toBeFocused();
  await page.keyboard.press("p");
  await expect(cell(page, "customer")).toBeFocused();

  // "c" switches the filter, and says which way.
  await page.keyboard.press("c");
  await expect(announcer(page)).toHaveText("Showing only the cells that differ");
  await expect(page.getByRole("checkbox", { name: "Changed only" })).toBeChecked();
  await expect(cell(page, "number")).toHaveCount(0);
  await page.keyboard.press("c");
  await expect(announcer(page)).toHaveText("Showing every cell");
  await expect(cell(page, "number")).toBeVisible();

  // Both readings are options of the page's list, each with its run in its name.
  const listbox = page.getByRole("listbox", { name: /^Page 1, 1 box/ });
  await tabTo(page, listbox);
  await expect(page.getByRole("option", { name: /^Run A, customer/ })).toHaveAttribute(
    "data-active",
    "true",
  );

  await page.keyboard.press("?");
  const help = page.getByRole("dialog", { name: "Keyboard shortcuts" });
  await expect(help).toContainText("Next cell that differs");
  await expect(help).toContainText("Show only the cells that differ, or all");
});

test.describe("in a narrow window", () => {
  test.use({ viewport: { width: 620, height: 800 } });

  test("a cell of a comparison brings both readings into view, and there is a way back", async ({
    page,
    request,
  }) => {
    const invoice = await ready(request, "invoice");
    const a = await ran(request, A, [invoice], "Spec A");
    const b = await ran(request, B, [invoice], "Spec B");
    await page.goto(`/compare/${a}/${b}`);

    // The table is wider than the window: the document's name stays, and a shadow says that
    // there is more.
    const wrap = page.locator(".grid-wrap");
    await expect
      .poll(() => sideScroll(wrap))
      .toEqual({ left: false, right: true, wider: true, edge: 0 });
    await scrollSide(wrap, "end");
    await expect
      .poll(() => sideScroll(wrap))
      .toEqual({ left: true, right: false, wider: true, edge: 0 });
    await expect(grid(page).getByRole("rowheader", { name: "invoice.pdf" })).toBeInViewport();

    const total = cell(page, "total");
    await total.click();
    const boxes = page.getByRole("listbox", { name: /^Page 1, / });
    await expect(boxes).toBeFocused();
    await expect(page.getByRole("option", { name: /^Run A, total: / })).toBeInViewport();
    await expect(page.getByRole("option", { name: /^Run A, total: / })).toHaveAttribute(
      "data-active",
      "true",
    );
    await page.getByRole("button", { name: "Back to the cell in the table" }).click();
    await expect(total).toBeFocused();
    await expect(total).toBeInViewport();
  });
});
