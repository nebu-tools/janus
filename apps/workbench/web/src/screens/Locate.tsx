// Click to locate: what was picked on a page, and the locators that find exactly it again.
//
// A word, a line, a cell or a drawn region is picked. The server answers with the text there
// and with every locator it ran against the document and found to read that text and no other.
// Inspect and the spec editor share this: the state (`useLocate`) and the panel that shows it.
import { useCallback, useEffect, useMemo, useState } from "react";

import { api } from "../api/client.ts";
import type { Offer, Pick } from "../api/client.ts";
import { useAnnounce } from "../lib/announce.tsx";
import { useLiveRun } from "../lib/liveRun.ts";
import type { LiveState } from "../lib/liveRun.ts";
import { Failure, Old } from "../ui/Failure.tsx";
import type { PageBox, Rect } from "../ui/PageView.tsx";

/** What a person pointed at: a box on a page, and what it is ("Word: Invoice", "A region"). */
export interface Picked {
  page: number;
  box: readonly [number, number, number, number];
  what: string;
}

export interface Locate {
  picked: Picked | null;
  /** Pick a box or a region of a page. */
  pick: (page: number, rect: Rect, what: string) => void;
  clear: () => void;
  found: LiveState<Picked, Pick> & { again: () => void };
  /** The boxes of a page with the pick drawn in. A box that is the pick is marked as chosen.
   * A region, which is no box of the page, is drawn around its words. */
  draw: (boxes: PageBox[], page: number) => PageBox[];
}

const PICKED_COLOR = "var(--page-picked)";
const plural = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;

export function useLocate(document: string): Locate {
  const announce = useAnnounce();
  const [picked, setPicked] = useState<Picked | null>(null);
  const found = useLiveRun<Picked, Pick>(
    picked,
    () => ({ delay: 0, run: (p, signal) => api.pick(document, p.page, p.box, signal) }),
    [document],
  );

  // The end of a pick is said once: how many locators find it.
  const answer = found.answer;
  useEffect(() => {
    if (!answer) return;
    if (answer.box === null) announce("No word is printed inside the box");
    else announce(`${plural(answer.offers.length, "locator")} for ${answer.text}`);
  }, [answer, announce]);

  const pick = useCallback(
    (page: number, rect: Rect, what: string) =>
      setPicked({ page, box: [rect.x0, rect.y0, rect.x1, rect.y1], what }),
    [],
  );
  const clear = useCallback(() => setPicked(null), []);

  const shown = found.shown;
  const stale = found.stale;
  const draw = useCallback(
    (boxes: PageBox[], page: number): PageBox[] => {
      if (picked?.page !== page) return boxes;
      const [x0, y0, x1, y1] = picked.box;
      const near = (a: number, b: number) => Math.abs(a - b) < 0.01;
      const at = boxes.findLastIndex(
        (box) =>
          !box.inert &&
          near(box.x0, x0) &&
          near(box.y0, y0) &&
          near(box.x1, x1) &&
          near(box.y1, y1),
      );
      if (at >= 0) {
        return boxes.map((box, index) =>
          index === at
            ? {
                ...box,
                color: PICKED_COLOR,
                look: "strong",
                selected: true,
                label: `Picked: ${box.label}`,
              }
            : box,
        );
      }
      const mark = { id: "picked", color: PICKED_COLOR, label: "", inert: true } as const;
      const list: PageBox[] = [...boxes, { ...mark, x0, y0, x1, y1, look: "strong" }];
      // The words the region holds, once the server has said which. They differ from the
      // region where it takes in white space.
      if (shown && !stale && shown.output.page === page && shown.output.boxes.length > 1) {
        for (const box of shown.output.boxes) list.push({ ...mark, ...box, look: "wash" });
      }
      return list;
    },
    [picked, shown, stale],
  );

  const pickClean = useCallback(
    (page: number, rect: Rect, what: string) => pick(page, rect, what.replace(/^Picked: /, "")),
    [pick],
  );

  return useMemo(
    () => ({ picked, pick: pickClean, clear, found, draw }),
    [picked, pickClean, clear, found, draw],
  );
}

/** Put text on the clipboard. The clipboard of a page is there only on this machine's own
 * address or over HTTPS, and the browser may refuse it; then the text is copied as a selection
 * is. Throws when neither way works. */
async function copyText(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    return;
  } catch {
    // No clipboard for this page, or not allowed: the older way follows.
  }
  const holder = window.document.createElement("textarea");
  holder.value = text;
  holder.setAttribute("readonly", "");
  holder.setAttribute("aria-hidden", "true");
  holder.style.position = "fixed";
  holder.style.opacity = "0";
  // Inside an open dialog, so that it can take the selection there too.
  const home = window.document.querySelector("dialog[open]") ?? window.document.body;
  const before = window.document.activeElement;
  home.append(holder);
  holder.select();
  let copied = false;
  try {
    copied = window.document.execCommand("copy");
  } finally {
    holder.remove();
    if (before instanceof HTMLElement) before.focus();
  }
  if (!copied) throw new Error("the browser did not copy");
}

interface PanelProps {
  locate: Locate;
  /** What to do to pick something on this screen, for when nothing is picked. */
  hint: string;
  /** Write a locator into the spec. It returns what happened, in words; `failed` says the
   * spec was not changed. Left out, the panel only copies. */
  onInsert?: (offer: Offer, text: string) => { said: string; failed: boolean };
}

const round = (value: number) => Math.round(value * 10) / 10;

/** A sentence from the server's words: "the value after the label 'Total'" with a capital. */
const sentence = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

export function LocatePanel({ locate, hint, onInsert }: PanelProps) {
  const announce = useAnnounce();
  const { picked, found } = locate;
  // What the last copy or insert came to, beside the locator it was for.
  // It belongs to one answer: another pick has no note.
  const [noted, setNote] = useState<{
    of: Pick;
    yaml: string;
    said: string;
    failed: boolean;
  } | null>(null);
  const shown = found.shown?.output ?? null;
  const note = noted !== null && noted.of === shown ? noted : null;

  const copy = async (offer: Offer) => {
    if (!shown) return;
    try {
      await copyText(offer.yaml);
      setNote({ of: shown, yaml: offer.yaml, said: "Copied.", failed: false });
      announce("Locator copied");
    } catch {
      setNote({
        of: shown,
        yaml: offer.yaml,
        said: "Not copied: the browser did not allow it. Select the locator and copy it.",
        failed: true,
      });
    }
  };

  const insert = (offer: Offer) => {
    if (!onInsert || !shown) return;
    const out = onInsert(offer, shown.text);
    setNote({ of: shown, yaml: offer.yaml, ...out });
    if (!out.failed) announce(out.said);
  };

  return (
    <section className="locate" aria-labelledby="locate-title">
      <div className="locate-head">
        <h2 id="locate-title">Locate</h2>
        {picked !== null ? (
          <button type="button" className="button" onClick={locate.clear}>
            Clear the pick
          </button>
        ) : null}
      </div>
      {picked === null ? <p className="quiet">{hint}</p> : null}
      {picked !== null && found.pending && shown === null ? (
        <p className="quiet">Looking for locators.</p>
      ) : null}
      {found.error !== null ? (
        <Failure
          what="The locators could not be found"
          why={found.error.message}
          again={found.again}
          testId="locate-failure"
        />
      ) : null}
      {picked !== null && shown !== null && found.stale ? (
        <Old testId="old-locators">These locators are for the earlier pick.</Old>
      ) : null}
      {picked !== null && shown !== null ? (
        <div className="locate-body" data-stale={found.stale}>
          {shown.box === null ? (
            <p data-testid="locate-empty">
              No word is printed inside the box. Draw it around the text, so that the middle of each
              word is inside.
            </p>
          ) : (
            <>
              <dl className="locate-facts">
                <div>
                  <dt>Text</dt>
                  <dd className="locate-text">{shown.text}</dd>
                </div>
                <div>
                  <dt>Page</dt>
                  <dd>{shown.page}</dd>
                </div>
                <div>
                  <dt>Box</dt>
                  <dd>
                    <code>
                      {[shown.box.x0, shown.box.y0, shown.box.x1, shown.box.y1]
                        .map(round)
                        .join(", ")}
                    </code>{" "}
                    <span className="quiet">points from the top left</span>
                  </dd>
                </div>
              </dl>
              <h3>Locators that find exactly this</h3>
              <ul className="offers">
                {shown.offers.map((offer) => (
                  <li key={offer.yaml} className="offer" data-locator={offer.locator}>
                    <p className="offer-says">{sentence(offer.says)}</p>
                    <code className="offer-yaml">{offer.yaml}</code>
                    <span className="offer-actions">
                      <button
                        type="button"
                        className="button"
                        aria-label={`Copy the locator: ${offer.says}`}
                        // A locator of the earlier pick is not to be taken for one of this pick.
                        disabled={found.stale}
                        onClick={() => void copy(offer)}
                      >
                        Copy
                      </button>
                      {onInsert ? (
                        <button
                          type="button"
                          className="button"
                          aria-label={`Insert into the field under the cursor: ${offer.says}`}
                          disabled={found.stale}
                          onClick={() => insert(offer)}
                        >
                          Insert
                        </button>
                      ) : null}
                    </span>
                    {note?.yaml === offer.yaml ? (
                      note.failed ? (
                        <p className="notice offer-note" role="alert">
                          {note.said}
                        </p>
                      ) : (
                        <p className="quiet offer-note">{note.said}</p>
                      )
                    ) : null}
                  </li>
                ))}
              </ul>
              {shown.offers.every((offer) => offer.locator === "region") ? (
                <p className="quiet">
                  No label, cell or heading finds exactly this text. The box does.
                </p>
              ) : null}
              {shown.related.length > 0 ? (
                <>
                  <h3>Close to it</h3>
                  <ul className="related">
                    {shown.related.map((related) => (
                      <li key={`${related.what}:${related.text}`}>
                        <button
                          type="button"
                          className="related-pick"
                          aria-label={`Pick ${related.what}: ${related.text}`}
                          disabled={found.stale}
                          onClick={() =>
                            locate.pick(shown.page, related.box, sentence(related.what))
                          }
                        >
                          <span className="related-what">{sentence(related.what)}</span>
                          <span className="related-text">{related.text}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                </>
              ) : null}
            </>
          )}
        </div>
      ) : null}
    </section>
  );
}
