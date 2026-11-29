// Click to locate: a word, a line, a cell or a drawn region is picked on a page, and the panel
// offers the locators that find exactly it. With the pointer and with the keyboard, on Inspect
// and in the spec editor.
import { expect, test } from "@playwright/test";
import type { Locator, Page } from "@playwright/test";

import { ready } from "./examples.ts";
import { announcer, tabTo, write } from "./steps.ts";

const panel = (page: Page) => page.getByRole("region", { name: "Locate" });
const word = (page: Page, text: string) =>
  page.getByRole("option", { name: `Word: ${text}`, exact: true });
const offers = (page: Page) => panel(page).locator(".offer");
const fact = (page: Page, name: string) =>
  panel(page).locator(".locate-facts > div").filter({ hasText: name }).locator("dd");

/** Drag on the page from one point to another, both as shares of the page's width and height. */
const drag = async (page: Page, sheet: Locator, from: [number, number], to: [number, number]) => {
  const box = (await sheet.boundingBox())!;
  const at = ([x, y]: [number, number]) => [box.x + box.width * x, box.y + box.height * y] as const;
  await page.mouse.move(...at(from));
  await page.mouse.down();
  await page.mouse.move(...at([(from[0] + to[0]) / 2, (from[1] + to[1]) / 2]), { steps: 4 });
  await page.mouse.move(...at(to), { steps: 4 });
  await page.mouse.up();
};

test("Inspect: a clicked word is offered by its label and by its box", async ({
  page,
  request,
}) => {
  const id = await ready(request, "invoice");
  await page.goto(`/d/${id}`);
  const side = page.getByRole("region", { name: "What Janus read" });
  await expect(panel(page)).toContainText("Click a box on a page");
  await side.getByRole("checkbox", { name: "Words" }).check();

  await word(page, "£391.20").click();
  await expect(fact(page, "Text")).toHaveText("£391.20");
  await expect(fact(page, "Page")).toHaveText("1");
  await expect(fact(page, "Box")).toContainText("434, 328.4, 468.3, 339");
  await expect(offers(page)).toHaveCount(2);
  await expect(offers(page).nth(0)).toContainText("The value after the label 'Total due'");
  await expect(offers(page).nth(0).locator("code")).toHaveText("{ label: Total due }");
  await expect(offers(page).nth(1)).toContainText("The words inside this box on page 1");
  await expect(announcer(page)).toHaveText("2 locators for £391.20");
  // The pick is drawn on the page and named.
  const picked = page.getByRole("option", { name: "Picked: Word: £391.20" });
  await expect(picked).toHaveAttribute("aria-selected", "true");
  await expect(picked).toHaveAttribute("data-look", "strong");
  // On Inspect there is no spec to insert into.
  await expect(panel(page).getByRole("button", { name: /^Insert/ })).toHaveCount(0);

  // Copy puts the locator on the clipboard: pasted into the search field, it is there.
  await panel(page)
    .getByRole("button", { name: "Copy the locator: the value after the label 'Total due'" })
    .click();
  await expect(offers(page).nth(0)).toContainText("Copied.");
  await expect(announcer(page)).toHaveText("Locator copied");
  const find = side.getByRole("searchbox", { name: "Find a phrase" });
  await find.click();
  await page.keyboard.press("ControlOrMeta+v");
  await expect(find).toHaveValue("{ label: Total due }");
  await find.fill("");

  // "Clear the pick" empties the panel and takes the box off the page.
  await panel(page).getByRole("button", { name: "Clear the pick" }).click();
  await expect(picked).toHaveCount(0);
  await expect(panel(page)).toContainText("Click a box on a page");
});

test("Inspect: a word inside a value leads to the value and its label", async ({
  page,
  request,
}) => {
  const id = await ready(request, "invoice");
  await page.goto(`/d/${id}`);
  const side = page.getByRole("region", { name: "What Janus read" });
  await side.getByRole("checkbox", { name: "Words" }).check();
  await word(page, "Street").click();
  await expect(fact(page, "Text")).toHaveText("Street");
  // Only its box finds exactly this word, and the panel says so.
  await expect(offers(page)).toHaveCount(1);
  await expect(panel(page)).toContainText("No label, cell or heading finds exactly this text.");
  const wider = panel(page).getByRole("button", {
    name: "Pick the value after the label 'Customer': Tern Street Riders",
  });
  await wider.click();
  await expect(fact(page, "Text")).toHaveText("Tern Street Riders");
  await expect(offers(page).nth(0).locator("code")).toHaveText("{ label: Customer }");
  await expect(announcer(page)).toHaveText("2 locators for Tern Street Riders");
});

test("Inspect: a cell is offered by row and column, and a header leads to its table", async ({
  page,
  request,
}) => {
  const id = await ready(request, "purchase-order");
  await page.goto(`/d/${id}`);
  const side = page.getByRole("region", { name: "What Janus read" });
  await side.getByRole("checkbox", { name: "Table cells" }).check();
  await page.getByRole("option", { name: "Cell, row 5, column 2 of p1t0: 2" }).click();
  await expect(offers(page).locator("code")).toHaveText([
    "{ label: SV-FIT, column: Qty }",
    "{ cell: {table: p1t0, row: SV-FIT, column: Qty} }",
    "{ cell: {table: p1t0, row: 5, column: 2} }",
    "{ region: {page: 1, box: [296.0, 250.0, 341.0, 266.0]} }",
  ]);
  await page.getByRole("option", { name: "Cell, row 1, column 2 of p1t0: Qty" }).click();
  await panel(page)
    .getByRole("button", { name: /^Pick the header row of table p1t0/ })
    .click();
  await expect(fact(page, "Text")).toHaveText("Code Description Qty Unit price Amount");
  await expect(offers(page).nth(0)).toContainText("The rows under the header of table p1t0");
  await expect(offers(page).nth(0)).toHaveAttribute("data-locator", "records");
});

test("Inspect: a dragged region is offered as a region", async ({ page, request }) => {
  const id = await ready(request, "invoice");
  await page.goto(`/d/${id}`);
  const sheet = page.locator('.scroller-page[data-page="1"] .pageview');
  await expect(sheet.locator("img")).toHaveAttribute("data-loaded", "true");
  // Around the three totals at the lower right of the invoice.
  await drag(page, sheet, [0.63, 0.355], [0.92, 0.407]);
  await expect(fact(page, "Text")).toHaveText(
    "Subtotal £326.00 VAT (20%) £65.20 Total due: £391.20",
  );
  await expect(offers(page)).toHaveCount(1);
  await expect(offers(page).locator("code")).toContainText("{ region: {page: 1, box: [");
  // The region is drawn, and so are the words it holds: five lines of them. They are marks
  // on the page, not boxes of its list.
  await expect(page.locator('.pageview-marks [data-box="picked"]')).toHaveCount(6);
  await expect(page.getByRole("option", { name: /^Picked/ })).toHaveCount(0);
  // The band is gone once the drag has ended.
  await expect(page.locator(".pageview-band")).toHaveCount(0);

  // A region over white paper holds no word, and the panel says what to do. It is drawn
  // where the page is in view: the pointer does not reach below the window.
  await drag(page, sheet, [0.1, 0.5], [0.4, 0.56]);
  await expect(panel(page).getByTestId("locate-empty")).toContainText(
    "No word is printed inside the box.",
  );
  await expect(announcer(page)).toHaveText("No word is printed inside the box");
  await expect(offers(page)).toHaveCount(0);

  // A click that slips a pixel or two is still a click, and draws no region.
  const heading = page.getByRole("option", { name: /^Heading, .*INVOICE/ });
  const at = (await heading.boundingBox())!;
  await page.mouse.move(at.x + 4, at.y + 4);
  await page.mouse.down();
  await page.mouse.move(at.x + 6, at.y + 5);
  await page.mouse.up();
  await expect(fact(page, "Text")).toHaveText("INVOICE");
});

test("Inspect: picking and widening a region with the keyboard", async ({ page, request }) => {
  const id = await ready(request, "invoice");
  await page.goto(`/d/${id}`);
  const side = page.getByRole("region", { name: "What Janus read" });
  const words = side.getByRole("checkbox", { name: "Words" });
  await tabTo(page, words);
  await page.keyboard.press("Space");
  // Headings off, so the first box in reading order is a word.
  await tabTo(page, side.getByRole("checkbox", { name: "Headings" }));
  await page.keyboard.press("Space");
  const listbox = page.getByRole("listbox", { name: /^Page 1, / });
  await tabTo(page, listbox, true);
  await page.keyboard.press("Home");
  const active = async () =>
    page.locator(`[id="${await listbox.getAttribute("aria-activedescendant")}"]`);
  await expect(await active()).toHaveAccessibleName("Word: Larkfield");

  // Enter picks the active box, as a click does.
  await page.keyboard.press("Enter");
  await expect(announcer(page)).toHaveText("1 locator for Larkfield");
  await expect(fact(page, "Text")).toHaveText("Larkfield");
  await expect(listbox).toBeFocused();

  // Shift and an arrow widen a region from that box to the next. Enter picks the region.
  await page.keyboard.press("Shift+ArrowRight");
  await page.keyboard.press("Shift+ArrowRight");
  await expect(page.locator(".pageview-band")).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(announcer(page)).toHaveText("1 locator for Larkfield Cycle Works");
  await expect(fact(page, "Text")).toHaveText("Larkfield Cycle Works");
  await expect(offers(page).locator("code")).toContainText("region");

  // Escape lets the widened region go and keeps the boxes. A second Escape leaves them.
  await page.keyboard.press("Escape");
  await expect(page.locator(".pageview-band")).toHaveCount(0);
  await expect(listbox).toHaveAttribute("aria-activedescendant", /.+/);
  await page.keyboard.press("Escape");
  await expect(listbox).not.toHaveAttribute("aria-activedescendant", /.+/);

  // The offers are buttons, reached with Tab. "x" clears the pick.
  await tabTo(
    page,
    panel(page).getByRole("button", { name: /^Copy the locator: the words inside/ }),
  );
  await page.keyboard.press("x");
  await expect(panel(page)).toContainText("Click a box on a page");

  // The shortcut sheet lists the keys.
  await page.keyboard.press("?");
  const help = page.getByRole("dialog", { name: "Keyboard shortcuts" });
  await expect(help).toContainText("Clear the pick");
  await expect(help).toContainText("Widen a region from the box to the next");
});

test("Spec editor: a locator is inserted into the field under the cursor", async ({
  page,
  request,
}) => {
  const id = await ready(request, "invoice");
  await page.goto(`/d/${id}/spec`);
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  const editor = page.getByRole("textbox", { name: "Spec, in YAML" });
  const results = page.getByRole("region", { name: "Results" });
  const lines = () => editor.locator(".cm-line").allInnerTexts();
  await expect(panel(page)).toContainText("Drag over text on the page");

  // A field that has only its name, with the cursor on its line.
  await write(page, "name: Picked\nfields:\n  total:");
  const tools = page.getByRole("group", { name: "Pick on the page" });
  await tools.getByRole("checkbox", { name: "Words" }).check();
  await word(page, "£391.20").click();
  await expect(offers(page)).toHaveCount(2);
  await panel(page)
    .getByRole("button", {
      name: "Insert into the field under the cursor: the value after the label 'Total due'",
    })
    .click();
  expect(await lines()).toEqual(["name: Picked", "fields:", "  total: { label: Total due }"]);
  await expect(offers(page).nth(0)).toContainText("Inserted into the field total");
  // The editor has the keyboard again, and the spec runs with the new locator.
  await expect(editor).toBeFocused();
  await expect(results.locator('.fieldrow[data-path="total"]')).toContainText("£391.20");
  await expect(results).toContainText("1 field extracted");

  // On an empty line under the fields, a new field is made and named after the label.
  await page.keyboard.press("Enter");
  await word(page, "LC-2026-0318").click();
  await expect(offers(page).nth(0).locator("code")).toHaveText("{ label: Invoice No. }");
  await panel(page)
    .getByRole("button", { name: /^Insert into the field under the cursor: the value after/ })
    .click();
  expect(await lines()).toEqual([
    "name: Picked",
    "fields:",
    "  total: { label: Total due }",
    "  invoice_no: { label: Invoice No. }",
  ]);
  await expect(offers(page).nth(0)).toContainText("Added the field invoice_no");
  await expect(results).toContainText("2 fields extracted");

  // Replacing a field's locator keeps its other keys.
  await write(page, "fields:\n  total: { label: Subtotal, type: money GBP }");
  await expect(results.locator('.fieldrow[data-path="total"]')).toContainText("326.00 GBP");
  await word(page, "£391.20").click();
  await panel(page)
    .getByRole("button", { name: /^Insert into the field under the cursor: the value after/ })
    .click();
  expect(await lines()).toEqual(["fields:", "  total: { label: Total due, type: money GBP }"]);
  await expect(results.locator('.fieldrow[data-path="total"]')).toContainText("391.20 GBP");

  // Where the cursor is on no field, nothing is changed and the panel says why.
  await editor.click();
  await page.keyboard.press("ControlOrMeta+Home");
  await panel(page)
    .getByRole("button", { name: /^Insert into the field under the cursor: the value after/ })
    .click();
  const refusal = offers(page).nth(0).getByRole("alert");
  await expect(refusal).toHaveText(
    "Not inserted. Put the cursor on a field, or on an empty line under fields:.",
  );
  expect(await lines()).toEqual(["fields:", "  total: { label: Total due, type: money GBP }"]);

  // An inserted locator is undone like typing.
  await editor.click();
  await page.keyboard.press("ControlOrMeta+End");
  await word(page, "£65.20").click();
  await expect(offers(page).nth(0).locator("code")).toHaveText("{ label: VAT (20%) }");
  await panel(page)
    .getByRole("button", { name: /^Insert into the field under the cursor: the value after/ })
    .click();
  expect((await lines())[1]).toBe("  total: { label: VAT (20%), type: money GBP }");
  await page.keyboard.press("ControlOrMeta+z");
  expect((await lines())[1]).toBe("  total: { label: Total due, type: money GBP }");
});

test("Spec editor: a region is dragged on the page and a field's box still picks its field", async ({
  page,
  request,
}) => {
  const id = await ready(request, "invoice");
  await page.goto(`/d/${id}/spec`);
  await write(page, "fields:\n  number: { label: Invoice No. }");
  const results = page.getByRole("region", { name: "Results" });
  await expect(results.locator('.fieldrow[data-path="number"]')).toContainText("LC-2026-0318");
  // A second field with only its name. The editor keeps the indent of the line above.
  await page.keyboard.press("Enter");
  await page.keyboard.type("stamp:");
  // With nothing switched on, the page has the fields' boxes only, and they pick fields.
  await page.locator('[data-box="number"]').click();
  await expect(results.locator('.fieldrow[data-path="number"]')).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(panel(page)).toContainText("Drag over text on the page");

  const sheet = page.locator('.scroller-page[data-page="1"] .pageview');
  await drag(page, sheet, [0.08, 0.07], [0.4, 0.105]);
  await expect(fact(page, "Text")).toHaveText("Larkfield Cycle Works");
  // The cursor was left on the last line, the field `stamp`.
  await panel(page)
    .getByRole("button", { name: /^Insert into the field under the cursor: the words inside/ })
    .click();
  await expect(results.locator('.fieldrow[data-path="stamp"]')).toContainText(
    "Larkfield Cycle Works",
  );
  await expect(results).toContainText("2 fields extracted");

  // Lines and cells can be switched on too, each a checkbox with a name.
  const tools = page.getByRole("group", { name: "Pick on the page" });
  await tools.getByRole("checkbox", { name: "Lines" }).check();
  await page.getByRole("option", { name: "Line: Customer: Tern Street Riders" }).click();
  await expect(fact(page, "Text")).toHaveText("Customer: Tern Street Riders");
});
