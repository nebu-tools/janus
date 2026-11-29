// The pages of one document with boxes drawn on them, beside a table whose cells open them.
// A run and a comparison share it.
import { useCallback, useEffect, useImperativeHandle, useRef } from "react";
import type { Ref } from "react";

import { api } from "../api/client.ts";
import type { Box, Inspection } from "../api/client.ts";
import { useLiveRun } from "../lib/liveRun.ts";
import { Failure } from "../ui/Failure.tsx";
import { PageScroller } from "../ui/PageScroller.tsx";
import type { PageScrollerHandle } from "../ui/PageScroller.tsx";
import type { PageBox } from "../ui/PageView.tsx";

interface Props {
  ref?: Ref<Pick<PageScrollerHandle, "step">>;
  /** The document whose pages are shown. Null shows `hint` in their place. */
  document: string | null;
  name: string;
  boxes: (page: number) => readonly PageBox[];
  /** The box to bring into view, whenever it changes. */
  target: Box | null;
  hint: string;
}

export function DocumentPages({ ref, document, name, boxes, target, hint }: Props) {
  const scroller = useRef<PageScrollerHandle>(null);
  const loaded = useLiveRun<string, Inspection>(
    document,
    () => ({ delay: 0, run: (id, signal) => api.inspect(id, undefined, signal) }),
    [],
  );
  const shown = loaded.shown?.input === document ? loaded.shown.output : null;
  useImperativeHandle(ref, () => ({ step: (delta) => scroller.current?.step(delta) }), []);

  // Once the pages are there, and whenever another box is asked for.
  const ready = shown !== null;
  useEffect(() => {
    if (ready && target) scroller.current?.show(target.page, target.y0);
  }, [ready, target]);

  const image = useCallback((page: number) => api.pageImage(document ?? "", page), [document]);

  if (document === null) {
    return (
      <div className="pages-hint">
        <p className="quiet">{hint}</p>
      </div>
    );
  }
  if (shown === null) {
    return (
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
    );
  }
  return (
    <PageScroller
      ref={scroller}
      pages={shown.pages}
      image={image}
      boxes={boxes}
      explain={api.whyNot}
    />
  );
}
