// Unsaved text: across screens and documents, in two and three tabs, and in a browser that
// cannot store it. Each test reads the text on screen, which is what a person would lose.
import { expect, test } from "@playwright/test";
import type { APIRequestContext, BrowserContext, Page } from "@playwright/test";

import { ready } from "./examples.ts";
import { specText, write } from "./steps.ts";

const editor = (page: Page) => page.getByRole("textbox", { name: "Spec, in YAML" });
const bar = (page: Page) => page.getByTestId("other-tab");
const note = (page: Page) => page.getByTestId("unstored");
const stored = (page: Page, id: string) =>
  page.evaluate(
    (key) => (JSON.parse(localStorage.getItem(key) ?? "null") as { text: string } | null)?.text,
    `janus.draft.${id}`,
  );
const storedAside = (page: Page, id: string) =>
  page.evaluate(
    (key) =>
      (JSON.parse(localStorage.getItem(key) ?? "[]") as { text: string }[]).map((k) => k.text),
    `janus.kept.${id}`,
  );

/** The editor shows exactly this text. */
const shows = (page: Page, text: string) => expect.poll(() => specText(page)).toBe(text);

/** Go to another screen and come back. The editor is taken down and put up again. */
const away = async (page: Page) => {
  await page.getByRole("link", { name: "Inspect", exact: true }).click();
  await expect(page.getByRole("region", { name: "What Janus read" })).toBeVisible();
  await page.getByRole("link", { name: "Spec editor", exact: true }).click();
  await expect(editor(page)).toBeVisible();
};

/** Tabs of one browser on the spec editor of one document, with nothing stored. */
const tabs = async (context: BrowserContext, id: string, count: number) => {
  const pages: Page[] = [];
  for (let i = 0; i < count; i++) {
    const page = await context.newPage();
    await page.goto(`/d/${id}/spec`);
    await expect(editor(page)).toBeVisible();
    pages.push(page);
  }
  return pages;
};

/** Count the times the browser asks before the page is left, and let it leave. */
const leaving = (page: Page) => {
  const asked = { times: 0 };
  page.on("dialog", (dialog) => {
    if (dialog.type() === "beforeunload") asked.times += 1;
    void dialog.accept();
  });
  return asked;
};

const FULL = () => {
  Storage.prototype.setItem = () => {
    throw new DOMException("full", "QuotaExceededError");
  };
};
const DENIED = () => {
  Object.defineProperty(window, "localStorage", {
    get() {
      throw new DOMException("denied", "SecurityError");
    },
  });
};

test("a second tab on the same document asks which text to keep", async ({ context, request }) => {
  const id = await ready(request, "invoice");
  const [a, b] = (await tabs(context, id, 2)) as [Page, Page];

  // A writes. B holds another text and shows the bar. Both texts are kept.
  await write(a, "name: from tab A\n");
  await expect(bar(b)).toBeVisible();
  await expect(bar(b)).toHaveRole("alert");
  await expect(bar(a)).toHaveCount(0);
  await write(b, "name: from tab B\n");
  await shows(b, "name: from tab B\n");
  await expect(bar(b)).toBeVisible();
  // The document's text is still A's, and B's is stored in a place of its own.
  expect(await stored(b, id)).toBe("name: from tab A\n");
  await expect.poll(() => storedAside(b, id)).toEqual(["name: from tab B\n"]);
  await expect(bar(a)).toHaveCount(0);
  await shows(a, "name: from tab A\n");

  // "Keep this text" stores B's text. Now A holds the other text and is asked.
  await bar(b).getByRole("button", { name: "Keep this text" }).click();
  await expect(bar(b)).toHaveCount(0);
  await expect.poll(() => stored(b, id)).toBe("name: from tab B\n");
  await expect(bar(a)).toBeVisible();
  await shows(a, "name: from tab A\n");

  // "Load the other tab's text" takes it. Both tabs hold one text and neither asks.
  await bar(a).getByRole("button", { name: "Load the other tab's text" }).click();
  await shows(a, "name: from tab B\n");
  await expect(bar(a)).toHaveCount(0);
  await expect(bar(b)).toHaveCount(0);
  await expect.poll(() => storedAside(a, id)).toEqual([]);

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
});

test("text typed while two tabs differ is still there after another screen", async ({
  context,
  request,
}) => {
  const id = await ready(request, "invoice");
  const [a, b] = (await tabs(context, id, 2)) as [Page, Page];
  await write(a, "name: A\n");
  await expect(bar(b)).toBeVisible();
  await write(b, "name: B unique\n");
  await shows(b, "name: B unique\n");

  await away(b);
  await shows(b, "name: B unique\n");
  await expect(bar(b)).toBeVisible();
  // Nothing was chosen, and A was not touched.
  await shows(a, "name: A\n");
  await expect(bar(a)).toHaveCount(0);

  // Another document and back: the same.
  const other = await ready(request, "parts-list");
  await b.getByRole("link", { name: "Documents", exact: true }).click();
  await b.getByRole("link", { name: "Write a spec for parts-list.pdf" }).click();
  await shows(b, "");
  await expect(bar(b)).toHaveCount(0);
  expect(b.url()).toContain(other);
  await b.getByRole("link", { name: "Documents", exact: true }).click();
  await b.getByRole("link", { name: "Write a spec for invoice.pdf" }).click();
  await shows(b, "name: B unique\n");
  await expect(bar(b)).toBeVisible();
});

test("two tabs that differ show the same two texts after a reload", async ({
  context,
  request,
}) => {
  const id = await ready(request, "invoice");
  const [a, b] = (await tabs(context, id, 2)) as [Page, Page];
  await write(a, "name: A\n");
  await expect(bar(b)).toBeVisible();
  await write(b, "name: B unique\n");
  await expect.poll(() => storedAside(b, id)).toEqual(["name: B unique\n"]);

  // Everything is stored, so the browser does not ask.
  const asked = leaving(b);
  await b.reload();
  expect(asked.times).toBe(0);
  await shows(b, "name: B unique\n");
  await expect(bar(b)).toBeVisible();
  await a.reload();
  await shows(a, "name: A\n");
  await expect(bar(a)).toHaveCount(0);

  // The choice is still open, and each answer does what it says.
  await bar(b).getByRole("button", { name: "Load the other tab's text" }).click();
  await shows(b, "name: A\n");
  await expect(bar(b)).toHaveCount(0);
});

test("three tabs keep three texts until each has chosen", async ({ context, request }) => {
  const id = await ready(request, "invoice");
  const [a, b, c] = (await tabs(context, id, 3)) as [Page, Page, Page];
  await write(a, "name: A\n");
  await expect(bar(b)).toBeVisible();
  await expect(bar(c)).toBeVisible();
  await write(b, "name: B\n");
  await write(c, "name: C\n");
  await expect
    .poll(async () => (await storedAside(a, id)).sort())
    .toEqual(["name: B\n", "name: C\n"]);

  // B keeps its text. A and C hold other texts and are asked. All three are on screen.
  await bar(b).getByRole("button", { name: "Keep this text" }).click();
  await expect(bar(a)).toBeVisible();
  await expect(bar(c)).toBeVisible();
  await expect(bar(b)).toHaveCount(0);
  for (const page of [a, b, c]) await away(page);
  await shows(a, "name: A\n");
  await shows(b, "name: B\n");
  await shows(c, "name: C\n");
  await expect
    .poll(async () => (await storedAside(a, id)).sort())
    .toEqual(["name: A\n", "name: C\n"]);

  // C takes B's text. A is still asked, and still shows its own after a reload.
  await bar(c).getByRole("button", { name: "Load the other tab's text" }).click();
  await shows(c, "name: B\n");
  await a.reload();
  await shows(a, "name: A\n");
  await expect(bar(a)).toBeVisible();
  await bar(a).getByRole("button", { name: "Keep this text" }).click();
  await expect(bar(b)).toBeVisible();
  await expect(bar(c)).toBeVisible();
  await shows(b, "name: B\n");
});

test("text one tab saves is still on screen and stored in a tab that holds it unsaved", async ({
  context,
  request,
}) => {
  const id = await ready(request, "invoice");
  const [a, b] = (await tabs(context, id, 2)) as [Page, Page];
  const text = "name: Shared\nfields:\n  number: { label: Invoice No. }\n";
  await write(a, text);
  await bar(b).getByRole("button", { name: "Load the other tab's text" }).click();
  await shows(b, text);

  // A saves: its text is unsaved no longer and leaves the storage. B still holds it unsaved.
  await a.getByRole("textbox", { name: "Spec name" }).fill("Shared draft");
  await a.getByRole("button", { name: "Save", exact: true }).click();
  await expect(a.locator(".spec-foot")).toHaveText("Saved as Shared draft");
  await shows(b, text);
  await expect(bar(b)).toHaveCount(0);
  await expect.poll(() => stored(b, id)).toBe(text);
  await b.reload();
  await shows(b, text);
  await request.delete("/api/specs/Shared%20draft");
});

for (const [how, breakStorage, why] of [
  ["is full", FULL, "the browser's storage is full"],
  ["cannot be reached", DENIED, "the browser does not let this page use its storage"],
] as const) {
  test(`text is kept on screen and said to be unstored when storage ${how}`, async ({
    page,
    request,
  }) => {
    const id = await ready(request, "invoice");
    await page.addInitScript(breakStorage);
    await page.goto(`/d/${id}/spec`);
    await expect(note(page)).toHaveCount(0);
    await write(page, "name: Unstored unique\n");
    await expect(note(page)).toHaveRole("alert");
    await expect(note(page)).toHaveText(
      `This text is not stored: ${why}. It stays here while this page is open, and the browser asks before the page is closed or loaded again.`,
    );
    await shows(page, "name: Unstored unique\n");

    await away(page);
    await shows(page, "name: Unstored unique\n");
    await expect(note(page)).toBeVisible();

    // Another document has nothing unstored and says nothing. This one still has its text.
    const other = await ready(request, "parts-list");
    await page.getByRole("link", { name: "Documents", exact: true }).click();
    await page.getByRole("link", { name: "Write a spec for parts-list.pdf" }).click();
    expect(page.url()).toContain(other);
    await shows(page, "");
    await expect(note(page)).toHaveCount(0);
    await write(page, "name: Parts, unstored\n");
    await expect(note(page)).toBeVisible();
    await page.getByRole("link", { name: "Documents", exact: true }).click();
    await page.getByRole("link", { name: "Write a spec for invoice.pdf" }).click();
    await shows(page, "name: Unstored unique\n");
    await page.getByRole("link", { name: "Documents", exact: true }).click();
    await page.getByRole("link", { name: "Write a spec for parts-list.pdf" }).click();
    await shows(page, "name: Parts, unstored\n");

    // The browser asks before the page is loaded again, on any screen.
    await page.getByRole("link", { name: "Documents", exact: true }).click();
    const asked = leaving(page);
    await page.reload();
    expect(asked.times).toBe(1);
  });
}

test("storage that fails after it worked keeps the newer text on screen", async ({
  page,
  request,
}) => {
  const id = await ready(request, "invoice");
  await page.goto(`/d/${id}/spec`);
  await write(page, "name: Stored\n");
  await expect.poll(() => stored(page, id)).toBe("name: Stored\n");
  await expect(note(page)).toHaveCount(0);

  await page.evaluate(() => {
    const real = Storage.prototype.setItem;
    (window as unknown as { mend: () => void }).mend = () => {
      Storage.prototype.setItem = real;
    };
    Storage.prototype.setItem = () => {
      throw new DOMException("full", "QuotaExceededError");
    };
  });
  await write(page, "name: Later, unstored\n");
  await expect(note(page)).toContainText("This text is not stored: the browser's storage is full.");
  expect(await stored(page, id)).toBe("name: Stored\n");
  await away(page);
  await shows(page, "name: Later, unstored\n");
  await expect(note(page)).toBeVisible();

  // Storage works again: the next change is stored, the line goes, and the browser asks nothing.
  await page.evaluate(() => (window as unknown as { mend: () => void }).mend());
  await write(page, "name: Stored again\n");
  await expect(note(page)).toHaveCount(0);
  await expect.poll(() => stored(page, id)).toBe("name: Stored again\n");
  const asked = leaving(page);
  await page.reload();
  expect(asked.times).toBe(0);
  await shows(page, "name: Stored again\n");
});

test("unsaved text in two documents is there in both, going from one to the other", async ({
  page,
  request,
}) => {
  const invoice = await ready(request, "invoice");
  const parts = await ready(request, "parts-list");
  await page.goto(`/d/${invoice}/spec`);
  await write(page, "name: For the invoice\n");
  await page.getByRole("link", { name: "Documents", exact: true }).click();
  await page.getByRole("link", { name: "Write a spec for parts-list.pdf" }).click();
  await shows(page, "");
  await write(page, "name: For the parts list\n");
  await page.getByRole("link", { name: "Documents", exact: true }).click();
  await page.getByRole("link", { name: "Write a spec for invoice.pdf" }).click();
  await shows(page, "name: For the invoice\n");
  await page.getByRole("link", { name: "Documents", exact: true }).click();
  await page.getByRole("link", { name: "Write a spec for parts-list.pdf" }).click();
  await shows(page, "name: For the parts list\n");
  expect(await stored(page, invoice)).toBe("name: For the invoice\n");
  expect(await stored(page, parts)).toBe("name: For the parts list\n");
});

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

test("a draft that one tab deletes or opens leaves the list that another tab has open", async ({
  context,
  request,
}) => {
  const id = await fresh(await context.newPage(), request, "Ask four");
  const [a, b] = (await tabs(context, id, 2)) as [Page, Page];
  // A sets two texts aside. B has the list open.
  for (const name of ["First", "Second"]) {
    await write(a, `name: ${name}\n`);
    await a.getByRole("button", { name: "Saved specs" }).click();
    await dialog(a).getByRole("button", { name: "Open Ask four" }).click();
    await ask(a).getByRole("button", { name: "Open, and keep my text as a draft" }).click();
  }
  await b.getByRole("button", { name: "Saved specs" }).click();
  await expect(kept(b)).toHaveCount(2);

  // A deletes one. It leaves B's open list.
  await a.getByRole("button", { name: "Saved specs" }).click();
  await kept(a)
    .nth(0)
    .getByRole("button", { name: /^Delete the draft/ })
    .click();
  await kept(a)
    .nth(0)
    .getByRole("button", { name: /^Yes, delete the draft/ })
    .click();
  await expect(kept(a)).toHaveCount(1);
  await expect(kept(b)).toHaveCount(1);
  await expect(kept(b)).toContainText("1 line");

  // A opens the other. Its editor holds the saved spec, so nothing is asked. The draft is in
  // A's editor, and in no list.
  await kept(a)
    .getByRole("button", { name: /^Open the draft/ })
    .click();
  expect(await lines(a)).toBe("name: First\n");
  await expect(kept(b)).toHaveCount(0);
  // B's editor was not touched: A's text is offered in the bar, and taken only when chosen.
  await b.keyboard.press("Escape");
  expect(await lines(b)).toBe("");
  await bar(b).getByRole("button", { name: "Load the other tab's text" }).click();
  await shows(b, "name: First\n");
  await request.delete("/api/specs/Ask%20four");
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
