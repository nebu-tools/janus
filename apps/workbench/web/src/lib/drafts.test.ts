import { describe, expect, it } from "vite-plus/test";

import { createDrafts, parseDraft, parseKept } from "./drafts.ts";
import type { Draft, Drafts } from "./drafts.ts";

const DOC = "d".repeat(64);
const OTHER_DOC = "e".repeat(64);
const text = (value: string): Draft => ({ text: value, name: "", base: null });

/** A browser: one storage that several tabs share. A write in one tab is told to the others,
 * as the `storage` event does. */
function browser() {
  const held = new Map<string, string>();
  const tabs = new Map<string, Drafts>();
  const told = new Map<string, (key: string | null, value: string | null) => void>();
  let failing: string | null = null;
  const refuse = () => {
    if (failing !== null) throw new DOMException("refused", failing);
  };
  const open = (tab: string, access = true, name = tab): Drafts => {
    const tell = (key: string | null, value: string | null) => {
      for (const [id, other] of tabs) if (id !== tab) other.changed(key, value);
    };
    told.set(tab, tell);
    const storage = {
      getItem: (key: string) => held.get(key) ?? null,
      setItem(key: string, value: string) {
        refuse();
        if (held.get(key) === value) return;
        held.set(key, value);
        tell(key, value);
      },
      removeItem(key: string) {
        refuse();
        if (held.delete(key)) tell(key, null);
      },
    };
    const owner = createDrafts({
      tab: name,
      rename: () => `${name} renamed`,
      storage: () => {
        if (!access) throw new DOMException("denied", "SecurityError");
        return storage;
      },
    });
    tabs.set(tab, owner);
    return owner;
  };
  return {
    open,
    /** Close a tab, or load it again: what it held in memory is gone. */
    close: (tab: string) => tabs.delete(tab),
    fail: (name: string | null) => (failing = name),
    /** A tab empties the storage, as `localStorage.clear()` does. */
    clear(tab: string) {
      held.clear();
      told.get(tab)!(null, null);
    },
    stored: (document = DOC) => parseDraft(held.get(`janus.draft.${document}`) ?? null)?.text,
    kept: (document = DOC) => parseKept(held.get(`janus.kept.${document}`) ?? null),
  };
}

describe("one tab", () => {
  it("stores what is typed and finds it after a reload", () => {
    const b = browser();
    const tab = b.open("a");
    expect(tab.view(DOC).draft.text).toBe("");
    tab.set(DOC, text("name: one\n"));
    expect(b.stored()).toBe("name: one\n");
    expect(tab.view(DOC).unstored).toBeNull();
    b.close("a");
    expect(b.open("a").view(DOC).draft.text).toBe("name: one\n");
  });

  it("drops the stored text once it equals the spec it came from", () => {
    const b = browser();
    const tab = b.open("a");
    tab.set(DOC, text("name: one\n"));
    tab.set(DOC, (d) => ({ ...d, base: d.text }));
    expect(b.stored()).toBeUndefined();
  });

  it("gives a new view after a change and the same one without", () => {
    const tab = browser().open("a");
    const before = tab.view(DOC);
    expect(tab.view(DOC)).toBe(before);
    let told = 0;
    tab.subscribe(() => told++);
    tab.set(DOC, text("x"));
    expect(told).toBe(1);
    expect(tab.view(DOC)).not.toBe(before);
    tab.set(DOC, (d) => d);
    expect(told).toBe(1);
  });

  it("holds the text of two documents apart", () => {
    const b = browser();
    const tab = b.open("a");
    tab.set(DOC, text("one"));
    tab.set(OTHER_DOC, text("two"));
    expect(tab.view(DOC).draft.text).toBe("one");
    expect(tab.view(OTHER_DOC).draft.text).toBe("two");
    expect([b.stored(DOC), b.stored(OTHER_DOC)]).toEqual(["one", "two"]);
  });
});

describe("two tabs on one document", () => {
  const conflict = () => {
    const b = browser();
    const a = b.open("a");
    const other = b.open("b");
    a.view(DOC);
    other.view(DOC);
    a.set(DOC, text("from A"));
    other.set(DOC, text("from B"));
    return { b, a, other };
  };

  it("keep both texts until a choice, each stored in a place of its own", () => {
    const { b, a, other } = conflict();
    expect(other.view(DOC).other?.text).toBe("from A");
    expect(other.view(DOC).draft.text).toBe("from B");
    expect(a.view(DOC).other).toBeNull();
    expect(b.stored()).toBe("from A");
    expect(b.kept().map((k) => [k.text, k.tab])).toEqual([["from B", "b"]]);
    expect(other.view(DOC).unstored).toBeNull();
    // The tab's own text is not one of its drafts set aside. The other tab lists it.
    expect(other.view(DOC).kept).toEqual([]);
    expect(a.view(DOC).kept.map((k) => k.text)).toEqual(["from B"]);
  });

  it("show the same conflict after a reload of the tab that was asked", () => {
    const { b } = conflict();
    b.close("b");
    const again = b.open("b").view(DOC);
    expect(again.draft.text).toBe("from B");
    expect(again.other?.text).toBe("from A");
  });

  it("leave the text of a tab that was closed in the list, as a draft", () => {
    const { b } = conflict();
    b.close("b");
    const fresh = b.open("c").view(DOC);
    expect(fresh.draft.text).toBe("from A");
    expect(fresh.other).toBeNull();
    expect(fresh.kept.map((k) => k.text)).toEqual(["from B"]);
  });

  it("end the conflict with this tab's text, and then the other tab is asked", () => {
    const { b, a, other } = conflict();
    other.keepMine(DOC);
    expect(other.view(DOC).other).toBeNull();
    expect(b.stored()).toBe("from B");
    expect(a.view(DOC).other?.text).toBe("from B");
    expect(a.view(DOC).draft.text).toBe("from A");
    expect(b.kept().map((k) => [k.text, k.tab])).toEqual([["from A", "a"]]);
  });

  it("end the conflict with the other tab's text", () => {
    const { b, a, other } = conflict();
    other.loadOther(DOC);
    expect(other.view(DOC).draft.text).toBe("from A");
    expect(other.view(DOC).other).toBeNull();
    expect(a.view(DOC).other).toBeNull();
    expect(b.kept()).toEqual([]);
    expect(b.stored()).toBe("from A");
  });

  it("end the conflict when the same text is typed in both", () => {
    const { b, a, other } = conflict();
    other.set(DOC, text("from A"));
    expect(other.view(DOC).other).toBeNull();
    expect(b.kept()).toEqual([]);
    expect(a.view(DOC).other).toBeNull();
  });

  it("end the conflict when this tab saves its text", () => {
    const { b, other } = conflict();
    b.close("a");
    other.set(DOC, (d) => ({ ...d, base: d.text }));
    expect(other.view(DOC).other).toBeNull();
    expect(b.stored()).toBeUndefined();
    expect(b.kept()).toEqual([]);
    // Reloading does not bring back the stale text from the other tab.
    b.close("b");
    expect(b.open("b").view(DOC).draft.text).toBe("");
    expect(b.open("b").view(DOC).other).toBeNull();
  });

  it("keep the conflict when typing reverts to the saved base instead of saving", () => {
    const b = browser();
    const a = b.open("a");
    const other = b.open("b");
    other.set(DOC, { name: "s", text: "saved", base: "saved" });
    a.set(DOC, text("from A"));
    other.set(DOC, (d) => ({ ...d, text: "saved+" }));
    expect(other.view(DOC).other?.text).toBe("from A");
    other.set(DOC, (d) => ({ ...d, text: "saved" }));
    expect(other.view(DOC).other?.text).toBe("from A");
    expect(b.stored()).toBe("from A");
  });

  it("store the text of a tab again when the other tab drops the document's text", () => {
    const b = browser();
    const a = b.open("a");
    const other = b.open("b");
    a.set(DOC, text("shared"));
    other.loadOther(DOC);
    expect(other.view(DOC).draft.text).toBe("shared");
    // A saves its text, so A has nothing unsaved and takes the text out of storage.
    a.set(DOC, (d) => ({ ...d, base: d.text }));
    // B still holds it, unsaved, and writes it down again.
    expect(other.view(DOC).draft.text).toBe("shared");
    expect(b.stored()).toBe("shared");
    expect(other.view(DOC).unstored).toBeNull();
    expect(a.view(DOC).other).toBeNull();
  });

  it("write a tab's text again when another tab deletes it from the list", () => {
    const { b, a, other } = conflict();
    const [listed] = a.view(DOC).kept;
    a.drop(DOC, listed!.id);
    expect(other.view(DOC).draft.text).toBe("from B");
    expect(b.kept().map((k) => k.text)).toEqual(["from B"]);
  });

  it("share the texts set aside, and neither overwrites the other's", () => {
    const b = browser();
    const a = b.open("a");
    const other = b.open("b");
    a.view(DOC);
    other.view(DOC);
    a.keep(DOC, { name: "one", text: "1" });
    other.keep(DOC, { name: "two", text: "2" });
    expect(a.view(DOC).kept.map((k) => k.name)).toEqual(["two", "one"]);
    // One tab deletes a text while the other lists it.
    a.drop(DOC, a.view(DOC).kept[0]!.id);
    expect(other.view(DOC).kept.map((k) => k.name)).toEqual(["one"]);
  });
});

describe("a tab made out of another, with the same name", () => {
  it("takes a new name, and both texts of a conflict stay stored", () => {
    const b = browser();
    const a = b.open("a");
    const first = b.open("first", true, "twin");
    const second = b.open("second", true, "twin");
    for (const tab of [a, first, second]) tab.view(DOC);
    a.set(DOC, text("from A"));
    first.set(DOC, text("from the first"));
    second.set(DOC, text("from the second"));
    expect(first.view(DOC).draft.text).toBe("from the first");
    expect(second.view(DOC).draft.text).toBe("from the second");
    expect(b.stored()).toBe("from A");
    expect(
      b
        .kept()
        .map((k) => k.text)
        .sort(),
    ).toEqual(["from the first", "from the second"]);
    expect(new Set(b.kept().map((k) => k.tab)).size).toBe(2);
  });
});

describe("storage that another tab empties", () => {
  it("gets the text and the texts set aside of an open tab again", () => {
    const b = browser();
    const a = b.open("a");
    const other = b.open("b");
    a.set(DOC, text("typed"));
    a.keep(DOC, { name: "aside", text: "set aside" });
    other.view(DOC);
    b.clear("b");
    expect(a.view(DOC).draft.text).toBe("typed");
    expect(b.stored()).toBe("typed");
    expect(b.kept().map((k) => k.text)).toEqual(["set aside"]);
    expect(a.view(DOC).unstored).toBeNull();
  });
});

describe("three tabs on one document", () => {
  it("keep three texts, and each choice asks the tabs that hold another text", () => {
    const b = browser();
    const [a, second, third] = ["a", "b", "c"].map((name) => b.open(name)) as [
      Drafts,
      Drafts,
      Drafts,
    ];
    for (const tab of [a, second, third]) tab.view(DOC);
    a.set(DOC, text("A"));
    second.set(DOC, text("B"));
    third.set(DOC, text("C"));
    expect(b.stored()).toBe("A");
    expect(
      b
        .kept()
        .map((k) => k.text)
        .sort(),
    ).toEqual(["B", "C"]);
    // B keeps its text. A and C hold other texts and are asked; all three are still stored.
    second.keepMine(DOC);
    expect(b.stored()).toBe("B");
    expect(a.view(DOC).other?.text).toBe("B");
    expect(third.view(DOC).other?.text).toBe("B");
    expect(
      b
        .kept()
        .map((k) => k.text)
        .sort(),
    ).toEqual(["A", "C"]);
    expect([a, second, third].map((tab) => tab.view(DOC).draft.text)).toEqual(["A", "B", "C"]);
    // C takes B's text. A is still asked.
    third.loadOther(DOC);
    expect(third.view(DOC).draft.text).toBe("B");
    expect(a.view(DOC).other?.text).toBe("B");
    expect(b.kept().map((k) => k.text)).toEqual(["A"]);
  });
});

describe("storage that refuses", () => {
  it("keeps the text in the owner and says why, from the start", () => {
    const b = browser();
    b.fail("QuotaExceededError");
    const tab = b.open("a");
    expect(tab.view(DOC).unstored).toBeNull();
    expect(tab.unstored()).toBe(false);
    tab.set(DOC, text("typed"));
    expect(tab.view(DOC).draft.text).toBe("typed");
    expect(tab.view(DOC).unstored).toBe("the browser's storage is full");
    expect(tab.unstored()).toBe(true);
    expect(b.stored()).toBeUndefined();
  });

  it("says so when it refuses after it worked, and no longer once it works again", () => {
    const b = browser();
    const tab = b.open("a");
    tab.set(DOC, text("stored"));
    b.fail("QuotaExceededError");
    tab.set(DOC, text("stored, and more"));
    expect(tab.view(DOC).unstored).toBe("the browser's storage is full");
    expect(tab.view(DOC).draft.text).toBe("stored, and more");
    expect(b.stored()).toBe("stored");
    b.fail(null);
    tab.set(DOC, text("stored, and more still"));
    expect(tab.view(DOC).unstored).toBeNull();
    expect(tab.unstored()).toBe(false);
  });

  it("keeps the text when the storage cannot be reached at all", () => {
    const tab = browser().open("a", false);
    expect(tab.view(DOC).draft.text).toBe("");
    tab.set(DOC, text("typed"));
    expect(tab.view(DOC).draft.text).toBe("typed");
    expect(tab.view(DOC).unstored).toBe("the browser does not let this page use its storage");
  });

  it("is of no concern while nothing unsaved is held", () => {
    const b = browser();
    b.fail("QuotaExceededError");
    const tab = b.open("a");
    tab.set(DOC, { text: "saved", name: "s", base: "saved" });
    expect(tab.view(DOC).unstored).toBeNull();
    tab.set(DOC, (d) => ({ ...d, name: "other name" }));
    expect(tab.unstored()).toBe(false);
  });

  it("keeps a text set aside in the owner, and says that it is not stored", () => {
    const b = browser();
    b.fail("QuotaExceededError");
    const tab = b.open("a");
    tab.keep(DOC, { name: "mine", text: "aside" });
    expect(tab.view(DOC).kept.map((k) => k.text)).toEqual(["aside"]);
    expect(tab.view(DOC).unstored).toBe("the browser's storage is full");
    // A second one joins the first, which storage never took.
    tab.keep(DOC, { name: "more", text: "aside too" });
    expect(tab.view(DOC).kept.map((k) => k.text)).toEqual(["aside too", "aside"]);
    for (const item of tab.view(DOC).kept) tab.drop(DOC, item.id);
    expect(tab.unstored()).toBe(false);
  });

  it("keeps an unstored text set aside when another tab changes the list", () => {
    const b = browser();
    const a = b.open("a");
    const other = b.open("b");
    other.keep(DOC, { name: "old", text: "already stored" });
    expect(a.view(DOC).kept.map((k) => k.text)).toEqual(["already stored"]);

    // Storage fills up before A sets a text aside.
    b.fail("QuotaExceededError");
    a.keep(DOC, { name: "only", text: "unique unsaved text" });
    expect(a.view(DOC).kept.map((k) => k.text)).toEqual(["unique unsaved text", "already stored"]);
    expect(a.unstored()).toBe(true);

    // Another tab updates the list while storage still refuses A's merged write.
    const foreign = JSON.stringify([
      { id: "foreign", name: "other", text: "from B", kept: new Date().toISOString() },
    ]);
    a.changed(`janus.kept.${DOC}`, foreign);
    expect(a.view(DOC).kept.map((k) => k.text)).toEqual(["unique unsaved text", "from B"]);
    expect(a.view(DOC).unstored).toBe("the browser's storage is full");
    expect(a.unstored()).toBe(true);

    // Once space frees up, another tab's update stores A's merged draft and clears the warning.
    b.fail(null);
    const foreign2 = JSON.stringify([
      { id: "foreign2", name: "other2", text: "from B2", kept: new Date().toISOString() },
    ]);
    a.changed(`janus.kept.${DOC}`, foreign2);
    expect(a.view(DOC).kept.map((k) => k.text)).toEqual(["unique unsaved text", "from B2"]);
    expect(b.kept().map((k) => k.text)).toEqual(["unique unsaved text", "from B2"]);
    expect(a.view(DOC).unstored).toBeNull();
    expect(a.unstored()).toBe(false);
  });
});
