import { describe, expect, it } from "vite-plus/test";

import { around, labelPlace, nearest, readingOrder } from "./PageView.tsx";
import { hiddenSides } from "./SideScroll.tsx";

const box = (x0: number, y0: number, x1: number, y1: number) => ({ x0, y0, x1, y1 });

describe("readingOrder", () => {
  it("reads row after row from the top, each row from the left", () => {
    const boxes = [box(200, 100, 260, 112), box(40, 300, 90, 312), box(40, 100, 90, 112)];
    expect(readingOrder(boxes)).toEqual([2, 0, 1]);
  });

  it("takes boxes whose tops are close as one row", () => {
    // The second word sits two units lower than the first, and is still on its line.
    const boxes = [box(120, 102, 180, 114), box(40, 100, 100, 112), box(40, 120, 100, 132)];
    expect(readingOrder(boxes)).toEqual([1, 0, 2]);
  });

  it("puts a box that holds others before them", () => {
    const table = box(40, 100, 400, 300);
    const cell = box(40, 100, 120, 120);
    expect(readingOrder([cell, table])).toEqual([1, 0]);
  });

  it("is empty for no boxes", () => {
    expect(readingOrder([])).toEqual([]);
  });
});

describe("nearest", () => {
  // Two columns of three rows.
  const grid = [
    box(40, 100, 100, 112),
    box(300, 100, 360, 112),
    box(40, 130, 100, 142),
    box(300, 130, 360, 142),
    box(40, 160, 100, 172),
    box(300, 160, 360, 172),
  ];

  it("goes down and up within a column", () => {
    expect(nearest(grid, 1, 1)).toBe(3);
    expect(nearest(grid, 3, 1)).toBe(5);
    expect(nearest(grid, 4, -1)).toBe(2);
  });

  it("has nothing past the last row or before the first", () => {
    expect(nearest(grid, 5, 1)).toBeNull();
    expect(nearest(grid, 0, -1)).toBeNull();
  });

  it("never stays on the row it is on", () => {
    expect(nearest([grid[0]!, grid[1]!], 0, 1)).toBeNull();
  });

  it("prefers a box straight below to a nearer one far to the side", () => {
    const boxes = [box(40, 100, 100, 112), box(400, 120, 460, 132), box(40, 150, 100, 162)];
    expect(nearest(boxes, 0, 1)).toBe(2);
  });

  it("is null for a box that is not there", () => {
    expect(nearest(grid, 9, 1)).toBeNull();
  });
});

describe("the region between two boxes", () => {
  const a = { x0: 10, y0: 10, x1: 30, y1: 20 };
  const b = { x0: 50, y0: 40, x1: 90, y1: 52 };

  it("is the least box that holds both, whichever comes first", () => {
    expect(around(a, b)).toEqual({ x0: 10, y0: 10, x1: 90, y1: 52 });
    expect(around(b, a)).toEqual(around(a, b));
    expect(around(a, a)).toEqual(a);
  });

  it("takes two points of a drag in any direction", () => {
    const point = (x: number, y: number) => ({ x0: x, y0: y, x1: x, y1: y });
    expect(around(point(80, 60), point(20, 30))).toEqual({ x0: 20, y0: 30, x1: 80, y1: 60 });
    expect(around(point(20, 60), point(80, 30))).toEqual({ x0: 20, y0: 30, x1: 80, y1: 60 });
  });
});

describe("labelPlace", () => {
  const page = { width: 600, height: 800 };
  const label = { width: 100, height: 14 };
  const word = box(100, 200, 160, 212);

  it("puts the label above a box when nothing is printed there", () => {
    expect(labelPlace(word, label, page, [word], 4)).toEqual({ x: 100, y: 182 });
  });

  it("goes below when a line is printed above the box", () => {
    const above = box(90, 184, 300, 196);
    expect(labelPlace(word, label, page, [word, above], 4)).toEqual({ x: 100, y: 216 });
  });

  it("goes beside the box when lines are printed above and below", () => {
    const lines = [box(90, 184, 300, 196), box(90, 216, 300, 228)];
    expect(labelPlace(word, label, page, [word, ...lines], 4)).toEqual({ x: 164, y: 199 });
    // Text to the right as well: the left is free.
    const right = box(264, 200, 400, 212);
    expect(labelPlace(box(200, 200, 260, 212), label, page, [...lines, right], 4)).toEqual({
      x: 96,
      y: 199,
    });
  });

  it("goes past a line of text when every place beside the box is taken", () => {
    // A word in a block of three lines: the lines above and below, and words on both sides.
    const block = [
      box(0, 184, 600, 196),
      box(0, 200, 96, 212),
      box(164, 200, 600, 212),
      box(0, 216, 600, 228),
    ];
    // Above the block is free, a line further up than the label would stand.
    expect(labelPlace(word, label, page, [word, ...block], 4)).toEqual({ x: 100, y: 168 });
    // With a heading there too, the place under the block is the next.
    const heading = box(0, 150, 600, 182);
    expect(labelPlace(word, label, page, [word, heading, ...block], 4)).toEqual({ x: 100, y: 230 });
  });

  it("goes above when no place is free, and below at the top of the page", () => {
    const all = [box(0, 0, 600, 800)];
    expect(labelPlace(word, label, page, all, 4)).toEqual({ x: 100, y: 182 });
    expect(labelPlace(box(100, 5, 160, 17), label, page, all, 4)).toEqual({ x: 100, y: 21 });
  });

  it("stays on the page at its right edge", () => {
    expect(labelPlace(box(560, 200, 590, 212), label, page, [], 4)).toEqual({ x: 500, y: 182 });
  });
});

describe("hiddenSides", () => {
  it("names the sides of a scrolled box that hide something", () => {
    expect(hiddenSides(0, 300, 300)).toEqual({ left: false, right: false });
    expect(hiddenSides(0, 300, 900)).toEqual({ left: false, right: true });
    expect(hiddenSides(200, 300, 900)).toEqual({ left: true, right: true });
    expect(hiddenSides(600, 300, 900)).toEqual({ left: true, right: false });
    // Half a pixel of rounding hides nothing.
    expect(hiddenSides(0.5, 300, 300.6)).toEqual({ left: false, right: false });
  });
});
