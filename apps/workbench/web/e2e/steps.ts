// Steps the browser tests share: typing a spec, moving with Tab, and making a request fail.
import { expect } from "@playwright/test";
import type { APIRequestContext, Locator, Page, Request } from "@playwright/test";

/** Replace the text of the spec editor. The first character is typed over the selection and
 * the rest is pasted, so the text is never blank on the way: a blank text clears the results. */
export const write = async (page: Page, text: string) => {
  const editor = page.getByRole("textbox", { name: "Spec, in YAML" });
  await editor.click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type(text.slice(0, 1));
  await page.keyboard.insertText(text.slice(1));
};

/** The text the spec editor holds. An empty editor shows a placeholder, which is no text. */
export const specText = (page: Page) =>
  page.getByRole("textbox", { name: "Spec, in YAML" }).evaluate((content) =>
    [...content.querySelectorAll(".cm-line")]
      .map((line) => {
        const copy = line.cloneNode(true) as Element;
        for (const extra of copy.querySelectorAll(".cm-placeholder, .cm-widgetBuffer"))
          extra.remove();
        return copy.textContent ?? "";
      })
      .join("\n"),
  );

/** Press Tab, or Shift and Tab, until `target` has focus. */
export const tabTo = async (page: Page, target: Locator, back = false) => {
  for (let i = 0; i < 80; i++) {
    if (await target.evaluate((element) => element === document.activeElement)) return;
    await page.keyboard.press(back ? "Shift+Tab" : "Tab");
  }
  await expect(target).toBeFocused();
};

/** What the screen's live region says. */
export const announcer = (page: Page) => page.getByTestId("announcer");

// Every way a request can fail: each error status, a server that never answers, and a server
// that is gone.
export const FAILURES = [400, 403, 404, 409, 413, 422, 500, "late", "gone"] as const;
export type Failure = (typeof FAILURES)[number];

/** The words the client shows for a failure. `seconds` is the deadline of the request. */
export const said = (failure: Failure, seconds = 30) =>
  typeof failure === "number"
    ? `refused with ${failure}`
    : failure === "gone"
      ? "the server did not answer"
      : `the server did not answer in ${seconds} seconds`;

export interface Broken {
  /** Wait until the failure is there to be shown. For a request that never answers, this
   * passes its deadline. */
  shown(seconds?: number): Promise<void>;
  /** Let the requests through again. */
  mend(): Promise<void>;
}

/**
 * Make every request that `which` picks fail the way `failure` names. Call it before the page
 * is opened when the failure is "late": the page's clock is taken over then.
 */
export const breakRequests = async (
  page: Page,
  failure: Failure,
  which: (request: Request, path: string) => boolean,
): Promise<Broken> => {
  let asked = 0;
  let passed = 0;
  if (failure === "late") await page.clock.install();
  const handler = async (route: Parameters<Parameters<Page["route"]>[1]>[0]) => {
    const request = route.request();
    if (!which(request, new URL(request.url()).pathname)) return route.fallback();
    asked++;
    if (typeof failure === "number") {
      return route.fulfill({ status: failure, json: { detail: `refused with ${failure}` } });
    }
    if (failure === "gone") return route.abort("connectionrefused");
    // "late": the request is never answered.
  };
  await page.route("**/api/**", handler);
  return {
    async shown(seconds = 30) {
      await expect.poll(() => asked).toBeGreaterThan(passed);
      passed = asked;
      if (failure === "late") await page.clock.fastForward((seconds + 1) * 1000);
    },
    mend: () => page.unroute("**/api/**", handler),
  };
};

export const opacity = (locator: Locator) =>
  locator.evaluate((element) => Number(getComputedStyle(element).opacity));

interface Printed {
  text: string;
  box: { x0: number; y0: number; x1: number; y1: number };
}

/**
 * Where the label of a box lies, as the page is drawn now: the words of the page it covers,
 * and whether there was room for it, which is a place right above, below, right or left of
 * `box` that is on the page and clear of every word. The rule is that a label covers no word
 * when there is room.
 */
export const labelOf = async (
  page: Page,
  request: APIRequestContext,
  document: string,
  number: number,
  box: Locator,
): Promise<{ covers: string[]; room: boolean }> => {
  const layout = (await (
    await request.get(`/api/documents/${document}/pages/${number}`)
  ).json()) as { words: Printed[] };
  const inspection = (await (await request.get(`/api/documents/${document}/inspect`)).json()) as {
    pages: { number: number; width: number; height: number }[];
  };
  const size = inspection.pages.find((p) => p.number === number)!;
  const view = (await page
    .locator(`.scroller-page[data-page="${number}"] .pageview`)
    .boundingBox())!;
  const label = (await page.locator(".pageview-label").boundingBox())!;
  const of = (await box.boundingBox())!;
  const words = layout.words.map((word) => ({
    text: word.text,
    x0: view.x + (word.box.x0 / size.width) * view.width,
    x1: view.x + (word.box.x1 / size.width) * view.width,
    y0: view.y + (word.box.y0 / size.height) * view.height,
    y1: view.y + (word.box.y1 / size.height) * view.height,
  }));
  type Place = { x: number; y: number; width: number; height: number };
  // `slack` shrinks or grows the place: half a pixel of rounding is no cover, and a place
  // that is free only by a pixel is no room to count on.
  const under = (at: Place, slack: number) =>
    words.filter(
      (word) =>
        word.x0 < at.x + at.width + slack &&
        word.x1 > at.x - slack &&
        word.y0 < at.y + at.height + slack &&
        word.y1 > at.y - slack,
    );
  const onPage = (at: Place) =>
    at.x >= view.x &&
    at.y >= view.y &&
    at.x + at.width <= view.x + view.width &&
    at.y + at.height <= view.y + view.height;
  const { width, height } = label;
  const x = Math.min(Math.max(of.x, view.x), view.x + view.width - width);
  const y = of.y + of.height / 2 - height / 2;
  const places: Place[] = [
    { x, y: of.y - 6 - height, width, height },
    { x, y: of.y + of.height + 6, width, height },
    { x: of.x + of.width + 6, y, width, height },
    { x: of.x - 6 - width, y, width, height },
  ];
  return {
    covers: under(label, -0.5).map((word) => word.text),
    room: places.some((at) => onPage(at) && under(at, 2).length === 0),
  };
};

/** A table that scrolls sideways: whether it hides something at each side, and where the
 * left edges of its box and of the first cell that stays are. */
export const sideScroll = (wrap: Locator) =>
  wrap.evaluate((element) => {
    const box = element.querySelector(".sidescroll-box")!;
    const stay = element.querySelector("tbody .stay")!;
    return {
      left: element.hasAttribute("data-more-left"),
      right: element.hasAttribute("data-more-right"),
      wider: box.scrollWidth > box.clientWidth,
      edge: Math.round(stay.getBoundingClientRect().left - box.getBoundingClientRect().left),
    };
  });

/** Scroll such a table sideways to `left`, or to its end. */
export const scrollSide = (wrap: Locator, left: number | "end") =>
  wrap.evaluate((element, to) => {
    const box = element.querySelector(".sidescroll-box")!;
    box.scrollLeft = to === "end" ? box.scrollWidth : to;
  }, left);
