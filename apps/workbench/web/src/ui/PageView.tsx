// One page of a document with boxes drawn over it.
//
// This file and PageView.css stand alone: they import nothing else from the workbench. Box
// coordinates are in the page's own units, the same units as `width` and `height`, with the
// origin at the top left.
//
// The boxes of a page are one list with one tab stop. The keyboard moves an active box through
// it, and the pointer and the keyboard report to the caller through the same callbacks: a box
// was chosen, or a region was. The pointer draws a region by dragging. The keyboard makes one
// by holding Shift while it moves: the region then reaches from the box it started on to the
// active box, and Enter chooses it.
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { KeyboardEvent, PointerEvent } from "react";

import "./PageView.css";

export interface PageBox {
  /** Returned by the events. Boxes that share an id are one thing drawn in several places. */
  id: string;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  /** Any CSS colour. */
  color: string;
  /** What the box is and holds: "Word: Invoice". It is the box's name for a screen reader, and
   * it is shown while the pointer is over the box or the keyboard is on it. */
  label: string;
  /** How the box is drawn. "outline" is the default. "twin" has a double border, to tell one
   * of two readings from the other without colour. */
  look?: "outline" | "wash" | "strong" | "twin";
  /** A letter or a short word printed at a corner of the box, such as "A": above the left
   * corner, or under the right one. */
  tag?: { text: string; at?: "left" | "right" };
  /** The box is the one chosen. */
  selected?: boolean;
  /** The box is only drawn. It is no option of the list, and neither the pointer nor the
   * keyboard comes to it: a mark around something that the list already holds, or a region. */
  inert?: boolean;
  /** The box belongs to an answer that is no longer current. It is drawn dimmed and dashed;
   * the label says what it belongs to. */
  old?: boolean;
}

export interface PageViewProps {
  /** The page image. It is stretched over the whole page. */
  src: string;
  /** The page's size, in the units the boxes use. */
  width: number;
  height: number;
  boxes: readonly PageBox[];
  /** What the page is called: "Page 3". */
  name: string;
  /** The pointer or the keyboard came to a box, or left the boxes (null). */
  onBoxActive?: (id: string | null) => void;
  /** A box was clicked, or Enter or Space was pressed on it. */
  onBoxChoose?: (id: string, box: PageBox) => void;
  /** A region was chosen: dragged with the pointer, or widened with Shift and the arrow keys
   * and chosen with Enter. Left out, the page offers neither. */
  onRegionChoose?: (region: Rect) => void;
  /** Where something is printed on the page, such as its words. The label of a box is put
   * where it covers none of these, when there is room. */
  printed?: readonly Rect[];
  /** Page Up (-1) or Page Down (1) was pressed on this page. */
  onPage?: (delta: -1 | 1) => void;
  /** Says why the image at `src` did not load, in words. Left out, the page says only that it
   * did not load. */
  explain?: (src: string) => Promise<string>;
  /** How long the image may take to load, in ms. */
  deadline?: number;
}

export type Rect = Pick<PageBox, "x0" | "y0" | "x1" | "y1">;

/** The least box that holds both. */
export function around(a: Rect, b: Rect): Rect {
  return {
    x0: Math.min(a.x0, a.x1, b.x0, b.x1),
    y0: Math.min(a.y0, a.y1, b.y0, b.y1),
    x1: Math.max(a.x0, a.x1, b.x0, b.x1),
    y1: Math.max(a.y0, a.y1, b.y0, b.y1),
  };
}

/** A drag has to go this far, in CSS pixels, before it draws a region: a click may slip. */
const DRAG_START = 5;

/** The order the boxes are read in: row after row from the top, each row from the left. Boxes
 * whose tops are close, measured by the lower of the two, are one row. Returns indexes. */
export function readingOrder(boxes: readonly Rect[]): number[] {
  const byTop = boxes.map((_, i) => i).sort((a, b) => boxes[a]!.y0 - boxes[b]!.y0);
  const order: number[] = [];
  let row: number[] = [];
  const flush = () => {
    row.sort((a, b) => boxes[a]!.x0 - boxes[b]!.x0 || boxes[b]!.y1 - boxes[a]!.y1 || a - b);
    order.push(...row);
    row = [];
  };
  for (const index of byTop) {
    const first = row[0] === undefined ? undefined : boxes[row[0]];
    const box = boxes[index]!;
    const lower = first ? Math.min(first.y1 - first.y0, box.y1 - box.y0) : 0;
    if (first && box.y0 - first.y0 >= Math.max(lower, 1) / 2) flush();
    row.push(index);
  }
  flush();
  return order;
}

/** The box nearest to `boxes[from]` above it (-1) or below it (1): the one with the least
 * distance, where a step to the side counts three times a step up or down. */
export function nearest(boxes: readonly Rect[], from: number, direction: -1 | 1): number | null {
  const here = boxes[from];
  if (!here) return null;
  const middle = (box: Rect) => (box.y0 + box.y1) / 2;
  let best: number | null = null;
  let least = Infinity;
  boxes.forEach((box, index) => {
    const dy = (middle(box) - middle(here)) * direction;
    if (index === from || dy <= 0.5) return;
    const aside = Math.max(box.x0 - here.x1, here.x0 - box.x1, 0);
    const distance = dy + 3 * aside;
    if (distance < least) {
      least = distance;
      best = index;
    }
  });
  return best;
}

/** Where the label of `box` goes: the top left corner of a label of the size `label` on a page
 * of the size `page`, all in the page's units, `gap` away from the box. The first place that
 * lies on the page and covers nothing in `printed` is taken: above the box, below it, to its
 * right, to its left, and then further above and below, step by step, up to four heights of
 * the label away, which is past a line or two of text. When none is free the label goes above
 * the box, or below it at the top of the page. */
export function labelPlace(
  box: Rect,
  label: { width: number; height: number },
  page: { width: number; height: number },
  printed: readonly Rect[],
  gap: number,
): { x: number; y: number } {
  const within = (value: number, most: number) => Math.min(Math.max(value, 0), Math.max(most, 0));
  const x = within(box.x0, page.width - label.width);
  const y = within((box.y0 + box.y1) / 2 - label.height / 2, page.height - label.height);
  const above = { x, y: box.y0 - gap - label.height };
  const below = { x, y: box.y1 + gap };
  const places = [above, below, { x: box.x1 + gap, y }, { x: box.x0 - gap - label.width, y }];
  for (let away = label.height / 2; away <= 4 * label.height; away += label.height / 2) {
    places.push({ x, y: above.y - away }, { x, y: below.y + away });
  }
  const onPage = (at: { x: number; y: number }) =>
    at.x >= 0 &&
    at.y >= 0 &&
    at.x + label.width <= page.width &&
    at.y + label.height <= page.height;
  const free = (at: { x: number; y: number }) =>
    !printed.some(
      (rect) =>
        rect.x0 < at.x + label.width &&
        rect.x1 > at.x &&
        rect.y0 < at.y + label.height &&
        rect.y1 > at.y,
    );
  return places.find((at) => onPage(at) && free(at)) ?? (onPage(above) ? above : below);
}

/** How far a label stands from its box, in CSS pixels. */
const LABEL_GAP = 6;
/** How high the letter at a corner of a box is, in CSS pixels, as PageView.css sets it. */
const TAG_HEIGHT = 15;

const place = (box: Rect) => `${box.x0}:${box.y0}:${box.x1}:${box.y1}`;

type Failed = { why: string } | null;

interface ImageProps {
  src: string;
  name: string;
  explain: ((src: string) => Promise<string>) | undefined;
  deadline: number;
}

/** The image of the page, or what stands in its place when it did not load. */
function PageImage({ src, name, explain, deadline }: ImageProps) {
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState<Failed>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (loaded || failed) return;
    const timer = setTimeout(
      () => setFailed({ why: `it did not load in ${deadline / 1000} seconds` }),
      deadline,
    );
    return () => clearTimeout(timer);
  }, [loaded, failed, attempt, deadline]);

  if (failed !== null) {
    return (
      <div className="pageview-failed" role="alert">
        <p>
          {name} could not be shown{failed.why === "" ? "." : `: ${failed.why}`}
        </p>
        <button
          type="button"
          onClick={() => {
            setFailed(null);
            setLoaded(false);
            setAttempt((n) => n + 1);
          }}
        >
          Load {name} again
        </button>
      </div>
    );
  }
  return (
    <img
      key={attempt}
      className="pageview-image"
      // A new address for the same image, so the browser asks for it again.
      src={attempt === 0 ? src : `${src}#again-${attempt}`}
      alt={name}
      draggable={false}
      decoding="async"
      data-loaded={loaded}
      onLoad={() => setLoaded(true)}
      onError={() => {
        setFailed({ why: "" });
        void explain?.(src).then((why) => setFailed((now) => (now ? { why } : now)));
      }}
    />
  );
}

export function PageView(props: PageViewProps) {
  const { src, width, height, boxes, name, onBoxActive, onBoxChoose, onPage, explain } = props;
  const { onRegionChoose, printed } = props;
  const deadline = props.deadline ?? 30_000;
  const base = useId();
  const list = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLDivElement>(null);
  const label = useRef<HTMLDivElement>(null);
  // The boxes in reading order, each with its place in the caller's order: a later box is
  // drawn over an earlier one.
  const ordered = useMemo(() => {
    const live = boxes.map((box, index) => ({ box, index })).filter(({ box }) => !box.inert);
    return readingOrder(live.map(({ box }) => box)).map((at) => live[at]!);
  }, [boxes]);
  const marks = useMemo(() => boxes.filter((box) => box.inert), [boxes]);
  // The box the keyboard is on is remembered by what and where it is, so it survives a new list
  // of boxes that still holds it.
  const [mark, setMark] = useState<string | null>(null);
  const [engaged, setEngaged] = useState(false);
  const [over, setOver] = useState<PageBox | null>(null);
  // The box a region widened with Shift starts on, by its mark.
  const [origin, setOrigin] = useState<string | null>(null);
  // The region the pointer is dragging.
  const [dragged, setDragged] = useState<Rect | null>(null);
  const drag = useRef<{ x: number; y: number; px: number; py: number; on: boolean } | null>(null);
  const justDragged = useRef(false);

  const markOf = (box: PageBox) => `${box.id}|${place(box)}`;
  const found = ordered.findIndex(({ box }) => markOf(box) === mark);
  const at = ordered.length === 0 ? -1 : Math.max(found, 0);
  const active = engaged ? (ordered[at]?.box ?? null) : null;
  const first =
    origin === null ? null : (ordered.find(({ box }) => markOf(box) === origin)?.box ?? null);
  const widened = active && first && first !== active ? around(first, active) : null;
  const band = dragged ?? widened;

  useEffect(() => {
    if (at < 0 || !engaged) return;
    list.current?.children[at]?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [at, engaged]);

  const go = (to: number | null) => {
    const next = to === null ? undefined : ordered[to];
    if (!next) return;
    setMark(markOf(next.box));
    setEngaged(true);
    onBoxActive?.(next.box.id);
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const rects = ordered.map(({ box }) => box);
    const from = engaged ? at : -1;
    const moves = event.key.startsWith("Arrow") || event.key === "Home" || event.key === "End";
    if (moves && onRegionChoose) {
      // Shift keeps the box the move starts on as one corner of a region. A move without it
      // lets the region go.
      if (!event.shiftKey) setOrigin(null);
      else if (first === null && active) setOrigin(markOf(active));
    }
    switch (event.key) {
      case "ArrowRight":
        go(Math.min(from + 1, ordered.length - 1));
        break;
      case "ArrowLeft":
        go(Math.max(from - 1, 0));
        break;
      case "ArrowDown":
        go(from < 0 ? at : (nearest(rects, from, 1) ?? from));
        break;
      case "ArrowUp":
        go(from < 0 ? at : (nearest(rects, from, -1) ?? from));
        break;
      case "Home":
        go(0);
        break;
      case "End":
        go(ordered.length - 1);
        break;
      case "PageDown":
      case "PageUp":
        if (!onPage) return;
        onPage(event.key === "PageDown" ? 1 : -1);
        break;
      case "Enter":
      case " ":
        if (!active) return;
        if (widened && onRegionChoose) onRegionChoose(widened);
        else onBoxChoose?.(active.id, active);
        break;
      case "Escape":
        if (!engaged) return;
        // The first Escape lets a widened region go. The next leaves the boxes.
        if (widened) {
          setOrigin(null);
          break;
        }
        setEngaged(false);
        onBoxActive?.(null);
        break;
      default:
        return;
    }
    event.preventDefault();
  };

  // Where the pointer is, in the page's units.
  const pointOf = (event: PointerEvent) => {
    const rect = frame.current!.getBoundingClientRect();
    return {
      x: Math.min(Math.max((event.clientX - rect.left) / rect.width, 0), 1) * width,
      y: Math.min(Math.max((event.clientY - rect.top) / rect.height, 0), 1) * height,
    };
  };
  const dragging = onRegionChoose
    ? {
        onPointerDown: (event: PointerEvent) => {
          if (event.button !== 0 || (event.target as Element).closest("button")) return;
          drag.current = { ...pointOf(event), px: event.clientX, py: event.clientY, on: false };
          justDragged.current = false;
        },
        onPointerMove: (event: PointerEvent) => {
          const start = drag.current;
          if (!start) return;
          const far = Math.hypot(event.clientX - start.px, event.clientY - start.py) >= DRAG_START;
          if (!start.on && !far) return;
          if (!start.on) {
            start.on = true;
            // From here every move and the release come to the page, also outside it.
            frame.current?.setPointerCapture(event.pointerId);
          }
          const now = pointOf(event);
          setDragged(
            around(
              { x0: start.x, y0: start.y, x1: start.x, y1: start.y },
              { x0: now.x, y0: now.y, x1: now.x, y1: now.y },
            ),
          );
        },
        onPointerUp: (event: PointerEvent) => {
          const start = drag.current;
          drag.current = null;
          if (!start?.on) return;
          const now = pointOf(event);
          justDragged.current = true;
          setDragged(null);
          setOrigin(null);
          onRegionChoose(
            around(
              { x0: start.x, y0: start.y, x1: start.x, y1: start.y },
              { x0: now.x, y0: now.y, x1: now.x, y1: now.y },
            ),
          );
        },
        onPointerCancel: () => {
          drag.current = null;
          setDragged(null);
        },
      }
    : {};

  const shown = dragged ? null : (over ?? active);
  // The label is measured as it is drawn and then put in its place, before the browser paints.
  useLayoutEffect(() => {
    const element = label.current;
    const page = frame.current?.getBoundingClientRect();
    if (!element || !shown || !page || page.width === 0) return;
    const unit = width / page.width;
    const size = { width: element.offsetWidth * unit, height: element.offsetHeight * unit };
    // The letter at a corner of the box belongs to the box: the label keeps off it too.
    const tag = shown.tag ? TAG_HEIGHT * unit : 0;
    const taken = {
      ...shown,
      y0: shown.y0 - (shown.tag && shown.tag.at !== "right" ? tag : 0),
      y1: shown.y1 + (shown.tag?.at === "right" ? tag : 0),
    };
    const at = labelPlace(taken, size, { width, height }, printed ?? [], LABEL_GAP * unit);
    element.style.left = `${(at.x / width) * 100}%`;
    element.style.top = `${(at.y / height) * 100}%`;
  }, [shown, printed, width, height]);
  return (
    <div
      ref={frame}
      className="pageview"
      data-drawing={dragged ? true : undefined}
      data-regions={onRegionChoose ? true : undefined}
      style={{ aspectRatio: `${width} / ${height}` }}
      {...dragging}
    >
      <PageImage key={src} src={src} name={name} explain={explain} deadline={deadline} />
      {ordered.length > 0 ? (
        <div
          ref={list}
          className="pageview-boxes"
          role="listbox"
          tabIndex={0}
          aria-label={`${name}, ${ordered.length} ${ordered.length === 1 ? "box" : "boxes"}`}
          aria-activedescendant={active ? `${base}-${at}` : undefined}
          onKeyDown={onKeyDown}
          onFocus={() => {
            if (at < 0) return;
            setEngaged(true);
            onBoxActive?.(ordered[at]!.box.id);
          }}
          onBlur={() => {
            setEngaged(false);
            setOrigin(null);
            onBoxActive?.(null);
          }}
        >
          {ordered.map(({ box, index }, position) => (
            <div
              key={`${box.id}:${index}`}
              id={`${base}-${position}`}
              className="pageview-box"
              role="option"
              aria-label={box.label}
              aria-selected={box.selected === true}
              data-look={box.look ?? "outline"}
              data-box={box.id}
              data-old={box.old ? true : undefined}
              data-active={active === box ? true : undefined}
              data-clickable={onBoxChoose ? true : undefined}
              style={{
                color: box.color,
                zIndex: index,
                left: `${(box.x0 / width) * 100}%`,
                top: `${(box.y0 / height) * 100}%`,
                width: `${(Math.max(box.x1 - box.x0, 0) / width) * 100}%`,
                height: `${(Math.max(box.y1 - box.y0, 0) / height) * 100}%`,
              }}
              onPointerEnter={() => {
                setOver(box);
                onBoxActive?.(box.id);
              }}
              onPointerLeave={() => {
                setOver((now) => (now === box ? null : now));
                onBoxActive?.(active ? active.id : null);
              }}
              onPointerDown={() => setMark(markOf(box))}
              onClick={() => {
                // The release that ends a drag is no click on the box under it.
                if (justDragged.current) justDragged.current = false;
                else onBoxChoose?.(box.id, box);
              }}
            >
              {box.tag ? (
                <span className="pageview-tag" aria-hidden="true" data-at={box.tag.at ?? "left"}>
                  {box.tag.text}
                </span>
              ) : null}
            </div>
          ))}
        </div>
      ) : null}
      {marks.length > 0 ? (
        <div className="pageview-marks" aria-hidden="true">
          {marks.map((box, index) => (
            <div
              key={`${box.id}:${index}`}
              className="pageview-box"
              data-look={box.look ?? "outline"}
              data-box={box.id}
              data-old={box.old ? true : undefined}
              style={{
                color: box.color,
                left: `${(box.x0 / width) * 100}%`,
                top: `${(box.y0 / height) * 100}%`,
                width: `${(Math.max(box.x1 - box.x0, 0) / width) * 100}%`,
                height: `${(Math.max(box.y1 - box.y0, 0) / height) * 100}%`,
              }}
            />
          ))}
        </div>
      ) : null}
      {band ? (
        <div
          className="pageview-band"
          aria-hidden="true"
          style={{
            left: `${(band.x0 / width) * 100}%`,
            top: `${(band.y0 / height) * 100}%`,
            width: `${((band.x1 - band.x0) / width) * 100}%`,
            height: `${((band.y1 - band.y0) / height) * 100}%`,
          }}
        />
      ) : null}
      {shown && shown.label !== "" ? (
        <div ref={label} className="pageview-label" aria-hidden="true">
          {shown.label}
        </div>
      ) : null}
    </div>
  );
}
