// Replacing text in the spec editor the way a person does: with the keyboard and the clipboard.
// It runs in Chromium and Firefox, because the two treat a paste over a selection differently.
import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

import { ready } from "./examples.ts";

const editor = (page: Page) => page.getByRole("textbox", { name: "Spec, in YAML" });
/** The editor's text, line by line. */
const text = async (page: Page) =>
  (await editor(page).locator(".cm-line").allInnerTexts()).map((line) => line.replace(/\n$/, ""));

test("select all, then paste: the editor holds what was copied", async ({ page, request }) => {
  const id = await ready(request, "invoice");
  await page.goto(`/d/${id}/spec`);
  await editor(page).click();
  await page.keyboard.type("name: First");
  await page.keyboard.press("Enter");
  await page.keyboard.type("fields:");
  await page.keyboard.press("Enter");
  await page.keyboard.type("  number: { label: Invoice No. }");
  const first = await text(page);
  expect(first).toEqual(["name: First", "fields:", "  number: { label: Invoice No. }"]);

  // Copy everything, type other text over it, then paste over all of that.
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.press("ControlOrMeta+c");
  await page.keyboard.type("other: text");
  expect(await text(page)).toEqual(["other: text"]);
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.press("ControlOrMeta+v");
  expect(await text(page)).toEqual(first);
  // The pasted spec is run like typed text.
  await expect(page.getByRole("region", { name: "Results" })).toContainText("1 field extracted");

  // And once more over the same text: a paste that changes nothing leaves it whole.
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.press("ControlOrMeta+v");
  expect(await text(page)).toEqual(first);
});

test("a paste over part of a line replaces that part", async ({ page, request }) => {
  const id = await ready(request, "invoice");
  await page.goto(`/d/${id}/spec`);
  // Text copied in another field of the page.
  const name = page.getByRole("textbox", { name: "Spec name" });
  await name.click();
  await page.keyboard.type("Total due");
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.press("ControlOrMeta+c");

  await editor(page).click();
  await page.keyboard.type("label: Wrong");
  for (let i = 0; i < "Wrong".length; i++) await page.keyboard.press("Shift+ArrowLeft");
  await page.keyboard.press("ControlOrMeta+v");
  expect(await text(page)).toEqual(["label: Total due"]);

  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.press("ControlOrMeta+v");
  expect(await text(page)).toEqual(["Total due"]);
});

// An input method, a dictation tool or an on-screen keyboard sends text as a composition and
// presses no key. `insertText` sends one. In Firefox the editor used to lose the composed text
// when it replaced a selection of more than one line.
test("composed text over several selected lines stays", async ({ page, request }) => {
  const id = await ready(request, "invoice");
  await page.goto(`/d/${id}/spec`);
  await editor(page).click();
  await page.keyboard.type("name: First");
  await page.keyboard.press("Enter");
  await page.keyboard.type("fields:");
  await page.keyboard.press("Enter");
  await page.keyboard.type("  number: { label: Invoice No. }");

  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.insertText("name: Composed");
  await expect.poll(() => text(page)).toEqual(["name: Composed"]);

  // Over the last two of three lines, and with a line break in the composed text.
  await page.keyboard.press("Enter");
  await page.keyboard.type("b: 2");
  await page.keyboard.press("Enter");
  await page.keyboard.type("c: 3");
  await page.keyboard.press("Shift+ArrowUp");
  await page.keyboard.insertText("3\nd: 4");
  await expect.poll(() => text(page)).toEqual(["name: Composed", "b: 23", "d: 4"]);

  // At the cursor, with nothing selected, nothing is added twice.
  await page.keyboard.insertText("5");
  await page.waitForTimeout(200);
  expect(await text(page)).toEqual(["name: Composed", "b: 23", "d: 45"]);
});
