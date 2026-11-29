// The text typed for a document, kept in the browser's storage under the document's hash until
// it is saved or equals the spec it came from.
//
// Two tabs can hold the same document. Storage has one place for it, so the tab that wrote last
// would win without a word. Here a tab that sees the other one write a different text stops
// writing, and says so, until the person picks one of the two texts.
//
// Storage can be full or switched off. Then the text lives only as long as the page, and the
// editor says that once.
//
// Opening a saved spec replaces the text in the editor. Text that is not saved is then either
// discarded, which the person has to choose, or set aside: kept in a list for the document,
// under its own key, until the person opens or deletes it. Nothing in that list is ever
// replaced or dropped by the workbench itself.
import { useCallback, useEffect, useState, useSyncExternalStore } from "react";

export interface Draft {
  text: string;
  name: string;
  /** The text of the spec last opened or saved; null when there was none. */
  base: string | null;
}

const EMPTY: Draft = { text: "", name: "", base: null };
const key = (document: string) => `janus.draft.${document}`;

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

/** Nothing a person typed would be lost with this draft: it equals the spec it came from. */
const settled = (draft: Draft) => draft.text === (draft.base ?? "");

// Whether the browser refused to store a draft. It is one fact for the whole page, said once
// however many documents are opened.
let refused = false;
let told = false;
const listeners = new Set<() => void>();
const tell = () => {
  for (const listener of listeners) listener();
};
const unstoredNow = () => refused && !told;
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** Do something with the storage. When it throws, the page knows the text is not stored. */
function stored<T>(use: () => T, otherwise: T): T {
  try {
    return use();
  } catch {
    if (!refused) {
      refused = true;
      tell();
    }
    return otherwise;
  }
}

export interface DraftState {
  draft: Draft;
  setDraft: (next: Draft | ((now: Draft) => Draft)) => void;
  /** The text another tab holds for this document, while it differs from this tab's and the
   * person has not chosen. This tab writes nothing while it is set. */
  other: Draft | null;
  /** Take the other tab's text. */
  loadOther: () => void;
  /** Keep this tab's text and store it over the other tab's. */
  keepMine: () => void;
  /** The browser cannot store the text, and this was not said before. */
  unstored: boolean;
  /** The person read that the text cannot be stored. */
  dismissUnstored: () => void;
}

interface Held {
  draft: Draft;
  /** What another tab stored for this document, while it differs from `draft`. */
  other: Draft | null;
}

export function useDraft(document: string): DraftState {
  const unstored = useSyncExternalStore(subscribe, unstoredNow);
  const [held, setHeld] = useState<Held>(() => ({
    draft: stored(() => parseDraft(localStorage.getItem(key(document))), null) ?? EMPTY,
    other: null,
  }));
  const { draft, other } = held;

  // Typing this tab's text into what the other tab holds ends the choice: there is one text.
  const setDraft = useCallback((next: Draft | ((now: Draft) => Draft)) => {
    setHeld((now) => {
      const draft = typeof next === "function" ? next(now.draft) : next;
      if (draft === now.draft) return now;
      return { draft, other: now.other?.text === draft.text ? null : now.other };
    });
  }, []);

  useEffect(() => {
    if (other !== null) return;
    stored(() => {
      if (settled(draft)) localStorage.removeItem(key(document));
      else localStorage.setItem(key(document), JSON.stringify(draft));
    }, undefined);
  }, [document, draft, other]);

  useEffect(() => {
    // The browser sends this to every tab but the one that wrote.
    const onStorage = (event: StorageEvent) => {
      const area = stored(() => localStorage, null);
      if (area === null || event.storageArea !== area || event.key !== key(document)) return;
      const theirs = parseDraft(event.newValue);
      // Nothing stored: the other tab holds nothing unsaved. The same text: nothing to choose.
      setHeld((now) => ({
        draft: now.draft,
        other: theirs === null || theirs.text === now.draft.text ? null : theirs,
      }));
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [document]);

  return {
    draft,
    setDraft,
    other,
    loadOther: () => setHeld((now) => ({ draft: now.other ?? now.draft, other: null })),
    keepMine: () => setHeld((now) => ({ draft: now.draft, other: null })),
    unstored,
    dismissUnstored: () => {
      told = true;
      tell();
    },
  };
}

/** Unsaved text that was set aside when a saved spec was opened over it. */
export interface Kept {
  id: string;
  name: string;
  text: string;
  /** When it was set aside, as an ISO time. */
  kept: string;
}

const keptKey = (document: string) => `janus.kept.${document}`;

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

export interface KeptState {
  /** The texts set aside for this document, the last one first. */
  kept: readonly Kept[];
  /** Set a text aside. */
  keep: (draft: Pick<Draft, "name" | "text">) => void;
  /** Take a text out of the list: it was opened or deleted. */
  drop: (id: string) => void;
}

/** The texts set aside for a document. Two tabs share the list: each change is made to what
 * storage holds at that moment, so neither tab overwrites what the other set aside. */
export function useKept(document: string): KeptState {
  const read = useCallback(
    () => stored(() => parseKept(localStorage.getItem(keptKey(document))), null),
    [document],
  );
  const [kept, setKept] = useState<readonly Kept[]>(() => read() ?? []);

  const change = useCallback(
    (edit: (now: readonly Kept[]) => readonly Kept[]) => {
      setKept((mine) => {
        // When storage cannot be read, the list lives in this page only.
        const next = edit(read() ?? mine);
        stored(() => {
          if (next.length === 0) localStorage.removeItem(keptKey(document));
          else localStorage.setItem(keptKey(document), JSON.stringify(next));
        }, undefined);
        return next;
      });
    },
    [document, read],
  );

  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key === keptKey(document)) setKept(parseKept(event.newValue));
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [document]);

  return {
    kept,
    keep: (draft) =>
      change((now) => [
        {
          id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
          name: draft.name,
          text: draft.text,
          kept: new Date().toISOString(),
        },
        ...now,
      ]),
    drop: (id) => change((now) => now.filter((item) => item.id !== id)),
  };
}

/** Whether a draft holds text that is saved nowhere. */
export const unsaved = (draft: Draft) => draft.text.trim() !== "" && !settled(draft);
