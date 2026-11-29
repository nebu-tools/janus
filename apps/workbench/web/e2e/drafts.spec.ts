// Unsaved text in two tabs, and in a browser that cannot store it.
import { expect, test } from "@playwright/test";
import type { APIRequestContext, Page } from "@playwright/test";

import { ready } from "./examples.ts";
import { specText, write } from "./steps.ts";

const editor = (page: Page) => page.getByRole("textbox", { name: "Spec, in YAML" });
const bar = (page: Page) => page.getByTestId("other-tab");
const stored = (page: Page, id: string) =>
  page.evaluate(
    (key) => (JSON.parse(localStorage.getItem(key) ?? "null") as { text: string } | null)?.text,
    `janus.draft.${id}`,
  );

const SENTENCE =
  "The browser cannot store unsaved text. It is kept only while this page stays open.";

test("a second tab on the same document asks which text to keep", async ({ context, request }) => {
  const id = await ready(request, "invoice");
  const a = await context.newPage();
  await a.goto(`/d/${id}/spec`);
  await a.evaluate(() => localStorage.clear());
  await a.reload();
  const b = await context.newPage();
  await b.goto(`/d/${id}/spec`);

  // A writes. B, which holds another text, shows the bar and stops writing.
  await write(a, "name: from tab A\n");
  await expect(bar(b)).toBeVisible();
  await expect(bar(b)).toHaveRole("alert");
  await expect(bar(a)).toHaveCount(0);
  await write(b, "name: from tab B\n");
  await expect(editor(b)).toContainText("from tab B");
  await expect(bar(b)).toBeVisible();
  expect(await stored(b, id)).toBe("name: from tab A\n");
  // B wrote nothing, so A has nothing to ask.
  await expect(bar(a)).toHaveCount(0);

  // "Keep this text" stores B's text. Now A holds the other text and is asked.
  await bar(b).getByRole("button", { name: "Keep this text" }).click();
  await expect(bar(b)).toHaveCount(0);
  await expect.poll(() => stored(b, id)).toBe("name: from tab B\n");
  await expect(bar(a)).toBeVisible();
  await expect(editor(a)).toContainText("from tab A");

  // "Load the other tab's text" takes it. Both tabs hold one text and neither asks.
  await bar(a).getByRole("button", { name: "Load the other tab's text" }).click();
  await expect(editor(a)).toContainText("from tab B");
  await expect(bar(a)).toHaveCount(0);
  await expect(bar(b)).toHaveCount(0);

  // Typing the other tab's text by hand ends the question too.
  await write(a, "name: third\n");
  await expect(bar(b)).toBeVisible();
  await write(b, "name: third\n");
  await expect(bar(b)).toHaveCount(0);

  // Another document's text is no concern of this tab.
  const other = await ready(request, "parts-list");
  await b.goto(`/d/${other}/spec`);
  await write(b, "name: parts\n");
  await expect.poll(() => stored(b, other)).toBe("name: parts\n");
  await expect(bar(a)).toHaveCount(0);
  await a.evaluate(() => localStorage.clear());
});

for (const [how, breakStorage] of [
  [
    "is full",
    () => {
      Storage.prototype.setItem = () => {
        throw new DOMException("full", "QuotaExceededError");
      };
    },
  ],
  [
    "is switched off",
    () => {
      Object.defineProperty(window, "localStorage", {
        get() {
          throw new DOMException("denied", "SecurityError");
        },
      });
    },
  ],
] as const) {
  test(`storage that ${how} is said once`, async ({ page, request }) => {
    const id = await ready(request, "invoice");
    await page.addInitScript(breakStorage);
    await page.goto(`/d/${id}/spec`);
    await write(page, "name: not stored\n");
    const note = page.getByTestId("unstored");
    await expect(note).toHaveRole("alert");
    await expect(note).toContainText(SENTENCE);
    await expect(editor(page)).toContainText("not stored");

    await note.getByRole("button", { name: "Understood" }).click();
    await expect(note).toHaveCount(0);
    // It is not said again: not for more text, and not for another document.
    await write(page, "name: still not stored\n");
    await expect(editor(page)).toContainText("still not stored");
    await page.getByRole("link", { name: "Inspect" }).click();
    await page.getByRole("link", { name: "Spec editor" }).click();
    await expect(editor(page)).toBeVisible();
    await expect(note).toHaveCount(0);
  });
}

// Opening a saved spec replaces the text in the editor. Text that is saved nowhere is never
// replaced without a choice.
const SAVED = "name: Saved one\nfields:\n  number: { label: Invoice No. }\n";
const MINE = "name: Mine\nfields:\n  customer: { label: Customer }\n";
const lines = specText;
const dialog = (page: Page) => page.getByRole("dialog", { name: "Saved specs" });
const ask = (page: Page) => page.getByTestId("ask-unsaved");
const kept = (page: Page) => dialog(page).getByTestId("kept-draft");

const fresh = async (page: Page, request: APIRequestContext, name: string) => {
  const id = await ready(request, "invoice");
  await request.put(`/api/specs/${encodeURIComponent(name)}`, { data: { text: SAVED } });
  await page.goto(`/d/${id}/spec`);
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  return id;
};

test("opening a saved spec over unsaved text asks, and keeps the text when told to", async ({
  page,
  request,
}) => {
  const id = await fresh(page, request, "Ask one");
  await write(page, MINE);
  await page.getByRole("textbox", { name: "Spec name" }).fill("Mine");
  await page.getByRole("button", { name: "Saved specs" }).click();
  await dialog(page).getByRole("button", { name: "Open Ask one" }).click();

  // The question, with its three answers. The first has the keyboard.
  await expect(ask(page)).toContainText("The editor holds text that is not saved");
  await expect(ask(page)).toContainText("Opening Ask one replaces it.");
  await expect(ask(page).getByRole("button")).toHaveText([
    "Keep editing",
    "Open, and keep my text as a draft",
    "Open, and discard my text",
  ]);
  await expect(ask(page).getByRole("button", { name: "Keep editing" })).toBeFocused();
  // Nothing has changed yet.
  expect(await lines(page)).toBe(MINE);

  // "Keep editing" goes back to the list and leaves the text.
  await ask(page).getByRole("button", { name: "Keep editing" }).click();
  await expect(ask(page)).toHaveCount(0);
  await expect(dialog(page).getByRole("button", { name: "Open Ask one" })).toBeVisible();
  expect(await lines(page)).toBe(MINE);

  // "Open, and keep my text as a draft" opens the spec and sets the text aside.
  await dialog(page).getByRole("button", { name: "Open Ask one" }).click();
  await ask(page).getByRole("button", { name: "Open, and keep my text as a draft" }).click();
  await expect(dialog(page)).toHaveCount(0);
  expect(await lines(page)).toBe(SAVED);
  await expect(page.locator(".spec-foot")).toHaveText(
    "Opened Ask one. Your text is kept as a draft.",
  );
  await expect(page.getByTestId("announcer")).toHaveText(
    "Opened Ask one. Your text is kept as a draft.",
  );

  // The draft is listed under the saved specs, also after a reload.
  await page.reload();
  expect(await lines(page)).toBe("");
  await page.getByRole("button", { name: "Saved specs" }).click();
  await expect(dialog(page)).toContainText("Drafts kept in this browser");
  await expect(kept(page)).toHaveCount(1);
  await expect(kept(page)).toContainText("Mine");
  await expect(kept(page)).toContainText("3 lines");
  const stored = await page.evaluate(
    (key) => JSON.parse(localStorage.getItem(key) ?? "[]") as { text: string }[],
    `janus.kept.${id}`,
  );
  expect(stored.map((item) => item.text)).toEqual([MINE]);

  // Opening the draft over an empty editor asks nothing. It leaves the list: the editor has it.
  await kept(page)
    .getByRole("button", { name: /^Open the draft Mine/ })
    .click();
  await expect(dialog(page)).toHaveCount(0);
  expect(await lines(page)).toBe(MINE);
  await page.getByRole("button", { name: "Saved specs" }).click();
  await expect(kept(page)).toHaveCount(0);
  await expect(dialog(page)).not.toContainText("Drafts kept in this browser");
  // It is unsaved text again, kept for the document as before.
  await page.keyboard.press("Escape");
  await page.reload();
  expect(await lines(page)).toBe(MINE);
  await request.delete("/api/specs/Ask%20one");
});

test("opening over unsaved text discards it only when that is chosen", async ({
  page,
  request,
}) => {
  const id = await fresh(page, request, "Ask two");
  await write(page, MINE);
  await page.getByRole("button", { name: "Saved specs" }).click();
  await dialog(page).getByRole("button", { name: "Open Ask two" }).click();
  await ask(page).getByRole("button", { name: "Open, and discard my text" }).click();
  expect(await lines(page)).toBe(SAVED);
  await expect(page.locator(".spec-foot")).toHaveText("Opened Ask two. Your text was discarded.");
  await page.getByRole("button", { name: "Saved specs" }).click();
  await expect(kept(page)).toHaveCount(0);
  expect(await page.evaluate((key) => localStorage.getItem(key), `janus.kept.${id}`)).toBeNull();

  // The text now equals the saved spec, so opening again asks nothing.
  await dialog(page).getByRole("button", { name: "Open Ask two" }).click();
  await expect(dialog(page)).toHaveCount(0);
  expect(await lines(page)).toBe(SAVED);

  // Closing the dialog while it asks changes nothing.
  await write(page, MINE);
  await page.getByRole("button", { name: "Saved specs" }).click();
  await dialog(page).getByRole("button", { name: "Open Ask two" }).click();
  await expect(ask(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog(page)).toHaveCount(0);
  expect(await lines(page)).toBe(MINE);
  await page.getByRole("button", { name: "Saved specs" }).click();
  await expect(ask(page)).toHaveCount(0);
  await request.delete("/api/specs/Ask%20two");
});

test("drafts set aside are never replaced, and are deleted only when that is chosen", async ({
  page,
  request,
}) => {
  await fresh(page, request, "Ask three");
  // Two texts are set aside, one after the other.
  for (const name of ["First draft", "Second draft"]) {
    await write(page, `name: ${name}\n`);
    await page.getByRole("button", { name: "Saved specs" }).click();
    await dialog(page).getByRole("button", { name: "Open Ask three" }).click();
    await ask(page).getByRole("button", { name: "Open, and keep my text as a draft" }).click();
  }
  await page.getByRole("textbox", { name: "Spec name" }).fill("Mine now");
  await write(page, MINE);
  await page.getByRole("button", { name: "Saved specs" }).click();
  await expect(kept(page)).toHaveCount(2);

  // Opening a draft over unsaved text asks as well. Kept, the editor's text joins the drafts.
  await kept(page)
    .nth(1)
    .getByRole("button", { name: /^Open the draft/ })
    .click();
  await expect(ask(page)).toContainText("Opening this text replaces it.");
  await ask(page).getByRole("button", { name: "Open, and keep my text as a draft" }).click();
  expect(await lines(page)).toBe("name: First draft\n");
  // That text names no fields. Its problem is said before anything else is done.
  await expect(page.getByTestId("announcer")).toHaveText(/The spec has a problem/);
  await page.getByRole("button", { name: "Saved specs" }).click();
  await expect(kept(page)).toHaveCount(2);
  await expect(kept(page).nth(0)).toContainText("Mine now");

  // Delete asks first. "Keep" leaves the draft and gives the keyboard back to its Delete.
  await kept(page)
    .nth(0)
    .getByRole("button", { name: /^Delete the draft Mine now/ })
    .click();
  await expect(kept(page).nth(0)).toContainText("Delete it?");
  await kept(page)
    .nth(0)
    .getByRole("button", { name: /^Keep the draft/ })
    .click();
  await expect(
    kept(page)
      .nth(0)
      .getByRole("button", { name: /^Delete the draft/ }),
  ).toBeFocused();
  await kept(page)
    .nth(0)
    .getByRole("button", { name: /^Delete the draft/ })
    .click();
  await kept(page)
    .nth(0)
    .getByRole("button", { name: /^Yes, delete the draft/ })
    .click();
  await expect(kept(page)).toHaveCount(1);
  await expect(page.getByTestId("announcer")).toHaveText("Draft deleted");
  await request.delete("/api/specs/Ask%20three");
});
