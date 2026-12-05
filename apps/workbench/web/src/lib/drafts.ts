// The one owner of unsaved spec text. It is made once for the page, above every screen, and
// holds for each document the text in the editor, whether that text is stored, and an open
// conflict with another tab, with both versions. A screen reads and writes through it and keeps
// no text of its own, so going to another screen or another document and back changes nothing.
//
// The browser's storage is where the owner writes the text down, so that a reload finds it. It
// is read once for a document, when the document is first opened. After that the owner is the
// truth while the page is open.
//
//   janus.draft.<document>   the text of the document, as the tab that wrote last holds it
//   janus.kept.<document>    a list: texts set aside when a spec was opened over them, and the
//                            text of each tab that is in a conflict, marked with the tab
//   janus.tab                in the session's storage: the name of this tab, kept over a reload
//
// A browser that makes a second tab out of a first gives both the same name. The tab that then
// sees its name on a text it did not write takes a new name.
//
// Two tabs can hold the same document. A tab that sees another tab store a different text shows
// both until the person chooses one. Until then it leaves the other tab's text where it is and
// writes its own into the list, so both are stored and a reload shows the same conflict. A tab
// that is closed before the choice leaves its text in the list as a draft like any other.
//
// Storage can be full or switched off. Text that could not be written stays in the owner, the
// editor says so, and the page asks before it is closed or loaded again.
import { useCallback, useEffect, useSyncExternalStore } from "react";

export interface Draft {
  text: string;
  name: string;
  /** The text of the spec last opened or saved; null when there was none. */
  base: string | null;
}

/** Unsaved text that was set aside, or the text of a tab that is in a conflict. */
export interface Kept {
  id: string;
  name: string;
  text: string;
  /** When it was set aside, as an ISO time. */
  kept: string;
  /** The tab whose text in a conflict this is. A text set aside has none. */
  tab?: string;
  /** For a tab's text: the spec it was opened from. */
  base?: string | null;
}

/** What the owner holds for one document. A new object after every change. */
export interface DraftView {
  draft: Draft;
  /** The other tab's text, while it differs from this tab's and the person has not chosen. */
  other: Draft | null;
  /** Why unsaved text of this document is not stored, or null when all of it is. */
  unstored: string | null;
  /** The texts set aside for this document, the last one first, without this tab's own. */
  kept: readonly Kept[];
}

export interface Drafts {
  /** What is held for a document. The first call for a document reads the storage. */
  view(document: string): DraftView;
  subscribe(listener: () => void): () => void;
  /** Change the text or the name in the editor. */
  set(document: string, next: Draft | ((now: Draft) => Draft)): void;
  /** End a conflict with the other tab's text. */
  loadOther(document: string): void;
  /** End a conflict with this tab's text, which is stored over the other tab's. */
  keepMine(document: string): void;
  /** Set a text aside. */
  keep(document: string, draft: Pick<Draft, "name" | "text">): void;
  /** Take a text out of the list: it was opened or deleted. */
  drop(document: string, id: string): void;
  /** Whether any document has unsaved text that is not stored. */
  unstored(): boolean;
  /** Another tab changed the storage under `key`. */
  changed(key: string | null, value: string | null): void;
}

export interface Environment {
  /** The storage shared by the tabs. Getting it may throw, and so may each of its methods. */
  storage: () => Pick<Storage, "getItem" | "setItem" | "removeItem">;
  /** The name of this tab. */
  tab: string;
  /** Another tab has this tab's name: take a new one. */
  rename?: () => string;
  now?: () => Date;
}

const EMPTY: Draft = { text: "", name: "", base: null };
const NO_KEPT: readonly Kept[] = [];
const draftKey = (document: string) => `janus.draft.${document}`;
const keptKey = (document: string) => `janus.kept.${document}`;

/** The draft in a stored value, or null when the value holds none. */
export function parseDraft(raw: string | null): Draft | null {
  try {
    const value: unknown = JSON.parse(raw ?? "null");
    const { text, name, base } = (value ?? {}) as Partial<Record<keyof Draft, unknown>>;
    if (typeof text === "string" && typeof name === "string") {
      return { text, name, base: typeof base === "string" ? base : null };
    }
  } catch {
    // Not a draft.
  }
  return null;
}

export function parseKept(raw: string | null): Kept[] {
  try {
    const value: unknown = JSON.parse(raw ?? "[]");
    if (!Array.isArray(value)) return [];
    return value.filter(
      (item: Partial<Record<keyof Kept, unknown>> | null): item is Kept =>
        typeof item?.id === "string" &&
        typeof item.name === "string" &&
        typeof item.text === "string" &&
        typeof item.kept === "string",
    );
  } catch {
    return [];
  }
}

/** Nothing a person typed would be lost with this draft: it equals the spec it came from. */
const settled = (draft: Draft) => draft.text === (draft.base ?? "");

/** Whether a draft holds text that is saved nowhere. */
export const unsaved = (draft: Draft) => draft.text.trim() !== "" && !settled(draft);

/** Why the storage refused, in words for the editor. */
function reason(error: unknown): string {
  const name = error instanceof Error ? error.name : "";
  if (name === "QuotaExceededError" || name === "NS_ERROR_DOM_QUOTA_REACHED") {
    return "the browser's storage is full";
  }
  if (name === "SecurityError") return "the browser does not let this page use its storage";
  return "the browser's storage did not take it";
}

interface Entry {
  draft: Draft;
  other: Draft | null;
  /** Why the text in the editor is not written down, or null when it is. */
  draftRefused: string | null;
  /** Every text of the list, with this tab's own. */
  kept: readonly Kept[];
  /** Ids of texts set aside by this tab that storage has not yet accepted. */
  unstoredKept: Set<string>;
  /** Why the list is not written down, or null when it is. */
  keptRefused: string | null;
  view: DraftView;
}

export function createDrafts(env: Environment): Drafts {
  const entries = new Map<string, Entry>();
  const listeners = new Set<() => void>();
  const now = env.now ?? (() => new Date());
  let tab = env.tab;
  const mine = (item: Kept) => item.tab === tab;

  /** Do something with the storage. A refusal is returned in words and nothing is thrown. */
  const tried = <T>(use: (storage: ReturnType<Environment["storage"]>) => T) => {
    try {
      return { value: use(env.storage()), refused: null };
    } catch (error) {
      return { value: null, refused: reason(error) };
    }
  };
  const read = (key: string) => tried((storage) => storage.getItem(key)).value;
  /** Write a value, or remove it when it is null. */
  const write = (key: string, value: string | null) =>
    tried((storage) => (value === null ? storage.removeItem(key) : storage.setItem(key, value)))
      .refused;

  const refresh = (entry: Entry) => {
    // Text is unstored only when its loss would lose something: unsaved text of the editor, or
    // a text set aside that storage has not accepted.
    const draftRefused = unsaved(entry.draft) ? entry.draftRefused : null;
    const keptRefused = entry.unstoredKept.size > 0 ? entry.keptRefused : null;
    entry.view = {
      draft: entry.draft,
      other: entry.other,
      unstored: draftRefused ?? keptRefused,
      kept: entry.kept.some(mine) ? entry.kept.filter((item) => !mine(item)) : entry.kept,
    };
  };
  const publish = (entry: Entry) => {
    refresh(entry);
    for (const listener of listeners) listener();
  };

  /** Change the list as storage holds it at this moment, so two tabs do not overwrite each
   * other. When storage cannot be read or written, the list lives in the owner. */
  const editKept = (document: string, entry: Entry, edit: (list: Kept[]) => Kept[]) => {
    // After a write that was refused, the owner's list is newer than what storage holds.
    const stored =
      entry.keptRefused === null
        ? tried((storage) => parseKept(storage.getItem(keptKey(document)))).value
        : null;
    const next = edit([...(stored ?? entry.kept)]);
    entry.kept = next;
    entry.keptRefused = write(keptKey(document), next.length ? JSON.stringify(next) : null);
    if (entry.keptRefused === null) entry.unstoredKept.clear();
  };

  /** Write the editor's text down. In a conflict it goes into the list, under this tab's
   * name, and the other tab's text stays where it is. Otherwise it is the document's text. */
  const persist = (document: string, entry: Entry) => {
    const { draft } = entry;
    const inConflict = entry.other !== null && unsaved(draft);
    if (inConflict || entry.kept.some(mine)) {
      editKept(document, entry, (list) => {
        const rest = list.filter((item) => !mine(item));
        if (!inConflict) return rest;
        const own: Kept = {
          id: `tab-${tab}`,
          name: draft.name,
          text: draft.text,
          kept: now().toISOString(),
          tab,
          base: draft.base,
        };
        return [own, ...rest];
      });
    }
    if (entry.other !== null) {
      entry.draftRefused = inConflict ? entry.keptRefused : null;
      return;
    }
    entry.draftRefused = write(draftKey(document), settled(draft) ? null : JSON.stringify(draft));
  };

  const open = (document: string): Entry => {
    const known = entries.get(document);
    if (known) return known;
    const kept = parseKept(read(keptKey(document)));
    const theirs = parseDraft(read(draftKey(document)));
    const own = kept.find(mine);
    const entry: Entry = {
      draft: own ? { text: own.text, name: own.name, base: own.base ?? null } : (theirs ?? EMPTY),
      other: own && theirs && theirs.text !== own.text ? theirs : null,
      draftRefused: null,
      kept,
      unstoredKept: new Set(),
      keptRefused: null,
      view: { draft: EMPTY, other: null, unstored: null, kept: NO_KEPT },
    };
    entries.set(document, entry);
    // This tab was in a conflict before a reload, and the other text is gone or the same now.
    if (own && entry.other === null) persist(document, entry);
    // No one is told: nothing was held for this document before, and a screen asks for it
    // while it renders.
    refresh(entry);
    return entry;
  };

  return {
    view: (document) => open(document).view,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    set(document, next) {
      const entry = open(document);
      const prev = entry.draft;
      const draft = typeof next === "function" ? next(prev) : next;
      if (draft === prev) return;
      entry.draft = draft;
      // Typing the other tab's text, or saving/opening a settled spec, ends the choice.
      const savedNow =
        draft.base !== null &&
        draft.text === draft.base &&
        (draft.base !== prev.base || (draft.text === prev.text && draft.name === prev.name));
      if (entry.other?.text === draft.text || savedNow) entry.other = null;
      persist(document, entry);
      publish(entry);
    },
    loadOther(document) {
      const entry = open(document);
      if (entry.other === null) return;
      entry.draft = entry.other;
      entry.other = null;
      persist(document, entry);
      publish(entry);
    },
    keepMine(document) {
      const entry = open(document);
      entry.other = null;
      persist(document, entry);
      publish(entry);
    },
    keep(document, draft) {
      const entry = open(document);
      const stamp = now();
      const id = `${stamp.getTime().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
      entry.unstoredKept.add(id);
      editKept(document, entry, (list) => [
        { id, name: draft.name, text: draft.text, kept: stamp.toISOString() },
        ...list,
      ]);
      publish(entry);
    },
    drop(document, id) {
      const entry = open(document);
      entry.unstoredKept.delete(id);
      editKept(document, entry, (list) => list.filter((item) => item.id !== id));
      publish(entry);
    },
    unstored: () => [...entries.values()].some((entry) => entry.view.unstored !== null),
    changed(key, value) {
      for (const [document, entry] of entries) {
        if (key === null) {
          // The storage was emptied. What this tab holds is written down again: its list, and
          // its text as the document's text.
          entry.other = null;
          for (const item of entry.kept) if (!mine(item)) entry.unstoredKept.add(item.id);
          entry.keptRefused = "the browser's storage was emptied";
          editKept(document, entry, (list) => list.filter((item) => !mine(item)));
          persist(document, entry);
          publish(entry);
        } else if (key === keptKey(document)) {
          const incoming = parseKept(value);
          // Keep any texts set aside in this tab that storage previously refused, so another
          // tab's change to the list never erases the only copy.
          const incomingIds = new Set(incoming.map((item) => item.id));
          const missing = entry.kept.filter(
            (item) => !mine(item) && entry.unstoredKept.has(item.id) && !incomingIds.has(item.id),
          );
          entry.kept = [...missing, ...incoming];
          // Only this tab writes under its name. A text under it that this tab does not hold
          // is another tab's, which has the same name: this tab takes a new one.
          const own = entry.kept.find(mine);
          const inConflict = entry.other !== null && unsaved(entry.draft);
          if (own && env.rename && !(inConflict && own.text === entry.draft.text)) {
            tab = env.rename();
          }
          if (missing.length > 0) {
            entry.keptRefused = write(keptKey(document), JSON.stringify(entry.kept));
            if (entry.keptRefused === null) entry.unstoredKept.clear();
          } else {
            entry.keptRefused = null;
            entry.unstoredKept.clear();
          }
          // Another tab took this tab's text out of the list. It is still in the editor.
          if (entry.other !== null && unsaved(entry.draft) && !entry.kept.some(mine)) {
            persist(document, entry);
          }
          publish(entry);
        } else if (key === draftKey(document)) {
          const theirs = parseDraft(value);
          if (theirs !== null && theirs.text === entry.draft.text) {
            // The same text in both tabs: nothing to choose, and the other tab stored it.
            entry.other = null;
            entry.draftRefused = null;
            if (entry.kept.some(mine)) {
              editKept(document, entry, (list) => list.filter((item) => !mine(item)));
            }
          } else {
            // Another text: both are kept until the person chooses. Nothing stored: the other
            // tab holds nothing unsaved, and this tab's text is the document's text again.
            entry.other = theirs;
            persist(document, entry);
          }
          publish(entry);
        }
      }
    },
  };
}

/** The name of this tab. The session's storage keeps it over a reload. */
function tabName(known = true): string {
  const fresh = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
  try {
    const name = known ? sessionStorage.getItem("janus.tab") : null;
    if (name) return name;
    sessionStorage.setItem("janus.tab", fresh);
  } catch {
    // Without it, a reload is a new tab, and its text in a conflict stays in the list.
  }
  return fresh;
}

let page: Drafts | null = null;

/** The page's one owner of drafts. */
export function drafts(): Drafts {
  if (page === null) {
    const owner = createDrafts({
      storage: () => localStorage,
      tab: tabName(),
      rename: () => tabName(false),
    });
    // The browser sends this to every tab but the one that wrote.
    window.addEventListener("storage", (event) => {
      let shared: Storage | null = null;
      try {
        shared = localStorage;
      } catch {
        // No storage, so no other tab's writes either.
      }
      if (shared !== null && event.storageArea === shared) owner.changed(event.key, event.newValue);
    });
    page = owner;
  }
  return page;
}

export interface DraftState extends DraftView {
  setDraft: (next: Draft | ((now: Draft) => Draft)) => void;
  loadOther: () => void;
  keepMine: () => void;
  keep: (draft: Pick<Draft, "name" | "text">) => void;
  drop: (id: string) => void;
}

/** A document's text and its texts set aside, read from and written to the page's owner. */
export function useDraft(document: string): DraftState {
  const owner = drafts();
  const view = useSyncExternalStore(owner.subscribe, () => owner.view(document));
  return {
    ...view,
    setDraft: useCallback((next) => owner.set(document, next), [owner, document]),
    loadOther: useCallback(() => owner.loadOther(document), [owner, document]),
    keepMine: useCallback(() => owner.keepMine(document), [owner, document]),
    keep: useCallback((draft) => owner.keep(document, draft), [owner, document]),
    drop: useCallback((id) => owner.drop(document, id), [owner, document]),
  };
}

/** While any document has unsaved text that is not stored, the browser asks before the page
 * is closed, loaded again or left. It asks nothing when everything is stored. */
export function useLeaveGuard(): void {
  const owner = drafts();
  const unstored = useSyncExternalStore(owner.subscribe, owner.unstored);
  useEffect(() => {
    if (!unstored) return;
    const ask = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      // Older engines ask only when this is set.
      event.returnValue = true;
    };
    window.addEventListener("beforeunload", ask);
    return () => window.removeEventListener("beforeunload", ask);
  }, [unstored]);
}
