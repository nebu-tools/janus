// The words, lines and cells of the pages in view, fetched page by page as the pages come into
// view. Inspect draws them, and the spec editor offers them for picking.
import { useCallback, useMemo, useRef, useState } from "react";

import { api, message } from "../api/client.ts";
import type { Box, PageLayout } from "../api/client.ts";

export interface PageLayouts {
  layouts: ReadonlyMap<number, PageLayout>;
  /** The boxes of the words of a page, once its layout is there. A label on the page keeps
   * off them. Hand it to the scroller. */
  printed: (page: number) => readonly Box[] | undefined;
  /** The pages now drawn: their layouts are fetched. Hand it to the scroller. */
  onRange: (first: number, last: number) => void;
  /** The pages whose layout did not load, and why the last of them did not. */
  unread: { pages: readonly number[]; why: string } | null;
  /** Ask again for the pages that did not load. */
  again: () => void;
}

export function usePageLayouts(document: string): PageLayouts {
  const [layouts, setLayouts] = useState<ReadonlyMap<number, PageLayout>>(new Map());
  const [unread, setUnread] = useState<PageLayouts["unread"]>(null);
  const asked = useRef(new Set<number>());

  const layout = useCallback(
    (page: number) => {
      if (asked.current.has(page)) return;
      asked.current.add(page);
      api.pageLayout(document, page).then(
        (answer) => setLayouts((current) => new Map(current).set(page, answer)),
        (e: unknown) => {
          asked.current.delete(page);
          setUnread((now) => ({
            pages: [...new Set([...(now?.pages ?? []), page])].sort((a, b) => a - b),
            why: message(e),
          }));
        },
      );
    },
    [document],
  );

  const onRange = useCallback(
    (first: number, last: number) => {
      for (let page = first; page <= last; page++) layout(page);
    },
    [layout],
  );

  const again = useCallback(() => {
    setUnread((now) => {
      // After this render, so the alert is gone before a new failure brings it back.
      queueMicrotask(() => now?.pages.forEach(layout));
      return null;
    });
  }, [layout]);

  const words = useMemo(
    () => new Map([...layouts].map(([page, layout]) => [page, layout.words.map((w) => w.box)])),
    [layouts],
  );
  const printed = useCallback((page: number) => words.get(page), [words]);

  return { layouts, printed, onRange, unread, again };
}

export const pagesNamed = (pages: readonly number[]) =>
  pages.length === 1 ? `page ${pages[0]}` : `pages ${pages.join(", ")}`;
