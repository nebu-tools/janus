// The pages of one document with boxes drawn on them, beside a table whose cells open them.
// A run and a comparison share it.
//
// In a narrow window the pages lie under the table and out of sight. Opening a cell there
// brings the pages into view and gives the keyboard to the boxes of the page, and a button
// above the pages goes back to the cell.
import { useCallback, useEffect, useImperativeHandle, useRef, useState } from "react";
import type { Ref } from "react";

import { api } from "../api/client.ts";
import type { Box, Inspection } from "../api/client.ts";
import { useLiveRun } from "../lib/liveRun.ts";
import { pagesNamed, usePageLayouts } from "../lib/pageLayouts.ts";
import { Failure } from "../ui/Failure.tsx";
import { PageScroller } from "../ui/PageScroller.tsx";
import type { PageScrollerHandle } from "../ui/PageScroller.tsx";
import type { PageBox } from "../ui/PageView.tsx";

/** The pages lie under the table, as the style sheet lays them out up to this width. */
export const pagesBelow = () => window.matchMedia("(max-width: 900px)").matches;

export interface DocumentPagesHandle {
  step(delta: -1 | 1): void;
  /** Bring the pages into view and give the keyboard to the boxes of the page that holds
   * `target`, once that page is drawn. */
  reveal(target: Box): void;
}

interface Props {
  ref?: Ref<DocumentPagesHandle>;
  /** The document whose pages are shown. Null shows `hint` in their place. */
  document: string | null;
  name: string;
  boxes: (page: number) => readonly PageBox[];
  /** The box to bring into view, whenever it changes. */
  target: Box | null;
  hint: string;
  /** Go back to the cell that opened the pages. */
  onBack: () => void;
}

export function DocumentPages({ ref, document, name, boxes, target, hint, onBack }: Props) {
  const frame = useRef<HTMLDivElement>(null);
  const scroller = useRef<PageScrollerHandle>(null);
  // The box whose page gets the keyboard once the pages are there.
  const wanted = useRef<Box | null>(null);
  const [asked, setAsked] = useState(0);
  const loaded = useLiveRun<string, Inspection>(
    document,
    () => ({ delay: 0, run: (id, signal) => api.inspect(id, undefined, signal) }),
    [],
  );
  const shown = loaded.shown?.input === document ? loaded.shown.output : null;
  const ready = shown !== null;

  const focus = useCallback(() => {
    const box = wanted.current;
    if (!box || !scroller.current) return;
    wanted.current = null;
    // Again, now that the pages are there and have their height.
    frame.current?.scrollIntoView({ block: "start" });
    scroller.current.show(box.page, box.y0);
    scroller.current.focus(box.page);
  }, []);
  useImperativeHandle(
    ref,
    () => ({
      step: (delta) => scroller.current?.step(delta),
      reveal(box) {
        wanted.current = box;
        frame.current?.scrollIntoView({ block: "start" });
        // The pages may still be those of another document. The effect runs once they are
        // this one's.
        setAsked((n) => n + 1);
      },
    }),
    [],
  );

  // Once the pages are there, and whenever another box is asked for.
  useEffect(() => {
    if (!ready) return;
    if (target) scroller.current?.show(target.page, target.y0);
    focus();
  }, [ready, target, asked, focus]);

  return (
    <div className="pages" ref={frame}>
      {document === null ? (
        <div className="pages-hint">
          <p className="quiet">{hint}</p>
        </div>
      ) : (
        <>
          <button type="button" className="button pages-back" onClick={onBack}>
            Back to the cell in the table
          </button>
          {shown === null ? (
            <div className="pages-hint">
              {loaded.error !== null ? (
                <Failure
                  what={`The pages of ${name} could not be loaded`}
                  why={loaded.error.message}
                  again={loaded.again}
                  testId="pages-failure"
                />
              ) : (
                <p className="quiet">Opening {name}.</p>
              )}
            </div>
          ) : (
            <Pages
              key={document}
              ref={scroller}
              document={document}
              pages={shown.pages}
              boxes={boxes}
            />
          )}
        </>
      )}
    </div>
  );
}

interface PagesProps {
  ref: Ref<PageScrollerHandle>;
  document: string;
  pages: Inspection["pages"];
  boxes: (page: number) => readonly PageBox[];
}

/** The pages of one document. The words of each page in view are fetched, so that the label
 * of a box is put where it covers none of them. */
function Pages({ ref, document, pages, boxes }: PagesProps) {
  const { printed, onRange, unread, again } = usePageLayouts(document);
  const image = useCallback((page: number) => api.pageImage(document, page), [document]);
  return (
    <>
      {unread !== null ? (
        <Failure
          what={`The words of ${pagesNamed(unread.pages)} could not be loaded`}
          why={unread.why}
          again={again}
          againLabel="Load them again"
          testId="layout-failure"
        />
      ) : null}
      <PageScroller
        ref={ref}
        pages={pages}
        image={image}
        boxes={boxes}
        printed={printed}
        onRange={onRange}
        explain={api.whyNot}
      />
    </>
  );
}
