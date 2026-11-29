// Write a spec and see what it extracts from the open document as you type.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { api, message } from "../api/client.ts";
import type {
  DocumentRow,
  ExtractOut,
  FieldOut,
  Inspection,
  Offer,
  SpecRow,
} from "../api/client.ts";
import { useAnnounce } from "../lib/announce.tsx";
import { unsaved as holdsUnsaved, useDraft, useKept } from "../lib/drafts.ts";
import type { Kept } from "../lib/drafts.ts";
import { fieldLabel, groupFields, outcome } from "../lib/fields.ts";
import { insertLocator } from "../lib/insertLocator.ts";
import { useLiveRun } from "../lib/liveRun.ts";
import { pagesNamed, usePageLayouts } from "../lib/pageLayouts.ts";
import { useShortcuts } from "../lib/shortcuts.tsx";
import { Dialog } from "../ui/Dialog.tsx";
import { Editor } from "../ui/Editor.tsx";
import type { EditorHandle } from "../ui/Editor.tsx";
import { Failure, Old } from "../ui/Failure.tsx";
import { PageScroller } from "../ui/PageScroller.tsx";
import type { PageScrollerHandle, ScrollerPage } from "../ui/PageScroller.tsx";
import type { PageBox, Rect } from "../ui/PageView.tsx";
import { FieldItem, shownValue, TONE, TONE_COLOR } from "./Fields.tsx";
import { LocatePanel, useLocate } from "./Locate.tsx";
import { StartRun } from "./StartRun.tsx";

const STARTER = `name: My spec
fields:
  # A label field reads the value printed after a label.
  number: { label: "Invoice No." }
`;

// What can be switched on for picking on the page, in the colours Inspect draws them in.
const PICKABLE = [
  { key: "words", name: "Words", color: "var(--page-words)" },
  { key: "lines", name: "Lines", color: "var(--page-lines)" },
  { key: "cells", name: "Table cells", color: "var(--page-cells)" },
] as const;
type Pickable = (typeof PICKABLE)[number]["key"];

const NONE: readonly FieldOut[] = [];
const NO_PAGES: readonly ScrollerPage[] = [];
const NO_SPECS: readonly SpecRow[] = [];

/** A spec to open, from the server or from the texts set aside. */
interface Opening {
  name: string;
  text: string;
  /** The text is saved under the name. A text that was set aside is not. */
  saved: boolean;
  /** The text set aside that this is, to take it out of the list once it is open. */
  kept?: string;
}

export function SpecEditor({ document }: { document: DocumentRow }) {
  const announce = useAnnounce();
  const { draft, setDraft, other, loadOther, keepMine, unstored, dismissUnstored } = useDraft(
    document.id,
  );
  const { kept, keep, drop } = useKept(document.id);
  const [note, setNote] = useState("");
  const [unsaved, setUnsaved] = useState<string | null>(null);
  const [listOpen, setListOpen] = useState(false);
  const [runOpen, setRunOpen] = useState(false);
  // The spec whose opening waits for a choice about the unsaved text in the editor.
  const [asking, setAsking] = useState<Opening | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [hovered, setHovered] = useState<string | null>(null);
  const [pickable, setPickable] = useState<ReadonlySet<Pickable>>(new Set());
  const scroller = useRef<PageScrollerHandle>(null);
  const results = useRef<HTMLDivElement>(null);
  const editor = useRef<EditorHandle>(null);

  const loaded = useLiveRun<string, Inspection>(
    document.id,
    () => ({ delay: 0, run: (id, signal) => api.inspect(id, undefined, signal) }),
    [],
  );
  const pages = loaded.shown?.output.pages ?? NO_PAGES;
  const { layouts, onRange, unread, again: readAgain } = usePageLayouts(document.id);
  const locate = useLocate(document.id);

  const specs = useLiveRun<"all", SpecRow[]>(
    "all",
    () => ({ delay: 0, run: (_, signal) => api.specs(signal) }),
    [],
  );

  // An empty editor runs nothing and shows nothing. While a spec does not load, the last
  // results stay in place, stale, under its problem.
  const blank = draft.text.trim() === "";
  const run = useLiveRun<string, ExtractOut>(
    blank ? null : draft.text,
    () => ({
      delay: 300,
      run: (text, signal) => api.extract(document.id, text, signal),
      keep: (out) => !out.problem,
    }),
    [document.id],
  );
  const fields = run.shown?.output.fields ?? NONE;
  const problem = run.answer?.problem ?? null;
  const stale = run.stale;
  const groups = useMemo(() => groupFields(fields), [fields]);
  const byPath = useMemo(() => new Map(fields.map((f) => [f.path, f])), [fields]);

  // The end of a run is said once: what the spec extracted, or that it has a problem.
  const answer = run.answer;
  useEffect(() => {
    if (!answer) return;
    announce(
      answer.problem
        ? "The spec has a problem. The results are for the earlier text."
        : outcome(groupFields(answer.fields ?? NONE)),
    );
  }, [answer, announce]);

  const select = useCallback(
    (path: string) => {
      setSelected(path);
      const field = byPath.get(path);
      const box = field?.boxes?.[0] ?? field?.candidates?.[0]?.boxes[0];
      if (box) scroller.current?.show(box.page, box.y0);
    },
    [byPath],
  );

  const pickField = useCallback((path: string) => {
    setSelected(path);
    const row = results.current?.querySelector(`[data-path="${CSS.escape(path)}"]`);
    row?.scrollIntoView({ block: "nearest" });
  }, []);

  const parents = useMemo(
    () => new Set(groups.filter((g) => g.records.length > 0).map((g) => g.field.path)),
    [groups],
  );
  const drawPick = locate.draw;
  const boxes = useCallback(
    (page: number): PageBox[] => {
      const list: PageBox[] = [];
      const old = stale ? ", for the earlier text" : "";
      for (const field of fields) {
        const mine = field.path === selected;
        // A records field covers its cells, so it is drawn only when it is the one selected.
        if (parents.has(field.path) && !mine) continue;
        const label = `Field ${fieldLabel(field, shownValue(field))}${old}`;
        const color = TONE_COLOR[TONE[field.status]];
        for (const box of field.boxes ?? []) {
          if (box.page !== page) continue;
          const look = mine ? "strong" : field.path === hovered ? "wash" : "outline";
          list.push({ id: field.path, ...box, color, label, look, selected: mine, old: stale });
        }
        if (!mine) continue;
        for (const candidate of field.candidates ?? []) {
          for (const box of candidate.boxes) {
            if (box.page !== page) continue;
            list.push({
              id: field.path,
              ...box,
              color: TONE_COLOR.warn,
              label: `Field ${field.path}, one of the places: ${candidate.printed}${old}`,
              look: "wash",
              old: stale,
            });
          }
        }
      }
      // What can be picked lies over the fields, so a word inside a field's box can be clicked.
      // A field stays reachable from its row in the results.
      const read = layouts.get(page);
      if (read) {
        if (pickable.has("cells")) {
          for (const c of read.cells) {
            const label = `Cell, row ${c.row}, column ${c.col} of ${c.table_id}`;
            list.push({
              id: `pick:cell:${c.table_id}:${c.row}:${c.col}`,
              ...c.box,
              color: PICKABLE[2].color,
              label,
            });
          }
        }
        if (pickable.has("lines")) {
          read.lines.forEach((line, i) => {
            const text = read.words
              .filter(
                (w) =>
                  w.box.y0 >= line.box.y0 - 1 &&
                  w.box.y1 <= line.box.y1 + 1 &&
                  w.box.x0 >= line.box.x0 - 1 &&
                  w.box.x1 <= line.box.x1 + 1,
              )
              .map((w) => w.text)
              .join(" ");
            list.push({
              id: `pick:line:${i}`,
              ...line.box,
              color: PICKABLE[1].color,
              label: `Line: ${text}`,
            });
          });
        }
        if (pickable.has("words")) {
          read.words.forEach((word, i) => {
            list.push({
              id: `pick:word:${i}`,
              ...word.box,
              color: PICKABLE[0].color,
              label: `Word: ${word.text}`,
            });
          });
        }
      }
      return drawPick(list, page);
    },
    [fields, parents, selected, hovered, stale, layouts, pickable, drawPick],
  );

  const { pick } = locate;
  const onBoxChoose = useCallback(
    (id: string, box: PageBox, page: number) => {
      if (id.startsWith("pick:")) pick(page, box, box.label);
      else pickField(id);
    },
    [pick, pickField],
  );
  const onRegionChoose = useCallback(
    (page: number, region: Rect) => pick(page, region, "A region"),
    [pick],
  );
  // The label shown for a box names its field. A box that is only there to be picked names none.
  const onBoxActive = useCallback(
    (id: string | null) => setHovered(id === null || id.startsWith("pick") ? null : id),
    [],
  );

  const image = useCallback((page: number) => api.pageImage(document.id, page), [document.id]);

  const refreshSpecs = specs.again;
  const save = async () => {
    const name = draft.name.trim();
    setNote("");
    if (name === "") {
      setUnsaved("Give the spec a name first.");
      return;
    }
    try {
      const text = draft.text;
      await api.saveSpec(name, text);
      setDraft((d) => ({ ...d, base: text }));
      setUnsaved(null);
      setNote(`Saved as ${name}`);
      announce(`Saved as ${name}`);
      refreshSpecs();
    } catch (e) {
      setUnsaved(`Not saved: ${message(e)}`);
    }
  };

  // Put a spec into the editor. Whatever was there has been dealt with by the caller.
  const put = (spec: Opening, said: string) => {
    setDraft({ text: spec.text, name: spec.name, base: spec.saved ? spec.text : null });
    if (spec.kept !== undefined) drop(spec.kept);
    setSelected(null);
    setUnsaved(null);
    setAsking(null);
    setNote(said);
    setListOpen(false);
    announce(said);
  };

  // Opening replaces the text in the editor. Text that is saved nowhere is never replaced
  // without a choice: the dialog asks first.
  const opened = (spec: Opening) => {
    if (holdsUnsaved(draft) && draft.text !== spec.text) setAsking(spec);
    else put(spec, `Opened ${spec.name || "the text set aside"}`);
  };
  const openAndKeep = (spec: Opening) => {
    keep({ name: draft.name, text: draft.text });
    put(spec, `Opened ${spec.name || "the text set aside"}. Your text is kept as a draft.`);
  };

  const insert = (offer: Offer, text: string) => {
    const hint = typeof offer.field["label"] === "string" ? offer.field["label"] : text;
    const out = editor.current?.change((now, cursor) =>
      insertLocator(now, cursor, offer.entries as readonly (readonly [string, string])[], hint),
    );
    if (!out) return { said: "The editor is not ready.", failed: true };
    if ("problem" in out) return { said: `Not inserted. ${out.problem}`, failed: true };
    return {
      said: out.made ? `Added the field ${out.field}` : `Inserted into the field ${out.field}`,
      failed: false,
    };
  };

  useShortcuts([
    { key: "mod+s", does: "Save the spec", run: () => void save() },
    { key: "mod+Enter", does: "Run the spec now", run: run.again },
    { key: "]", does: "Next page", run: () => scroller.current?.step(1) },
    { key: "[", does: "Previous page", run: () => scroller.current?.step(-1) },
    { key: "x", does: "Clear the pick", run: locate.clear },
  ]);

  const toggle = (key: Pickable) =>
    setPickable((current) => {
      const next = new Set(current);
      if (!next.delete(key)) next.add(key);
      return next;
    });

  return (
    <div className="spec">
      <h1 className="visually-hidden">Spec editor for {document.name}</h1>
      <section className="spec-edit" aria-label="Spec">
        <div className="spec-tools">
          <input
            className="field"
            aria-label="Spec name"
            placeholder="Spec name"
            maxLength={80}
            value={draft.name}
            onChange={(event) => {
              const name = event.currentTarget.value;
              setDraft((d) => ({ ...d, name }));
            }}
          />
          <button type="button" className="button primary" onClick={() => void save()}>
            Save
          </button>
          <button type="button" className="button" onClick={() => setListOpen(true)}>
            Saved specs
          </button>
          <button
            type="button"
            className="button spec-run"
            disabled={blank}
            onClick={() => setRunOpen(true)}
          >
            Run on documents
          </button>
          {unsaved !== null ? (
            <p className="notice failure spec-unsaved" role="alert" data-testid="save-failure">
              {unsaved}
            </p>
          ) : null}
        </div>
        {other !== null ? (
          <div className="bar-note" role="alert" data-testid="other-tab">
            <p>
              Another tab changed the unsaved text of this document. This tab has stopped storing
              its own.
            </p>
            <button type="button" className="button" onClick={loadOther}>
              Load the other tab's text
            </button>
            <button type="button" className="button" onClick={keepMine}>
              Keep this text
            </button>
          </div>
        ) : null}
        {unstored ? (
          <div className="bar-note" role="alert" data-testid="unstored">
            <p>
              The browser cannot store unsaved text. It is kept only while this page stays open.
            </p>
            <button type="button" className="button" onClick={dismissUnstored}>
              Understood
            </button>
          </div>
        ) : null}
        <Editor
          ref={editor}
          value={draft.text}
          onChange={(text) => setDraft((d) => (d.text === text ? d : { ...d, text }))}
          problem={problem ? { message: problem.message, line: problem.line ?? null } : null}
          label="Spec, in YAML"
          placeholder="name: My spec"
        />
        <p className="quiet spec-foot">
          {note || "Tab indents. Press Escape, then Tab, to leave the editor."}
        </p>
      </section>

      <section className="spec-results" aria-label="Results" ref={results}>
        <div className="spec-locate">
          <LocatePanel
            locate={locate}
            hint="Drag over text on the page to get a locator for it. Or switch on words, lines or cells above the page and click one."
            onInsert={insert}
          />
        </div>
        <div className="results-head">
          <h2>Results</h2>
          <span className="quiet" data-testid="run-status">
            {run.pending ? "Running." : !stale && groups.length > 0 ? outcome(groups) : ""}
          </span>
        </div>
        {loaded.error !== null ? (
          <Failure
            what="The pages could not be loaded"
            why={loaded.error.message}
            again={loaded.again}
            testId="pages-failure"
          />
        ) : null}
        {run.error !== null ? (
          <Failure
            what="The spec could not be run"
            why={run.error.message}
            again={run.again}
            againLabel="Run again"
            testId="run-failure"
          />
        ) : null}
        {problem ? (
          <div className="notice problem" role="alert" data-testid="spec-problem">
            <p>
              {problem.line ? `Line ${problem.line}: ` : ""}
              {problem.message}
            </p>
            {problem.line ? (
              <button
                type="button"
                className="button"
                onClick={() => editor.current?.goToLine(problem.line ?? 1)}
              >
                Go to line {problem.line}
              </button>
            ) : null}
          </div>
        ) : null}
        {stale ? <Old testId="old-results">These results are for the earlier text.</Old> : null}
        {blank ? (
          <div className="empty results-empty">
            <p>
              Write a spec on the left. Each field it names appears here with its status and value,
              shortly after you stop typing.
            </p>
            <button
              type="button"
              className="button"
              onClick={() => setDraft((d) => ({ ...d, text: STARTER }))}
            >
              Insert a starting spec
            </button>
          </div>
        ) : (
          <ul className="fields" data-stale={stale}>
            {groups.map((group) => (
              <FieldItem
                key={group.field.path}
                group={group}
                selected={selected}
                onSelect={select}
                onHover={setHovered}
              />
            ))}
          </ul>
        )}
      </section>

      <div className="spec-page">
        <fieldset className="picktools">
          <legend>Pick on the page</legend>
          {PICKABLE.map((layer) => (
            <label key={layer.key} className="layer">
              <input
                type="checkbox"
                checked={pickable.has(layer.key)}
                onChange={() => toggle(layer.key)}
              />
              <span className="swatch" style={{ color: layer.color }} />
              {layer.name}
            </label>
          ))}
          {unread !== null ? (
            <Failure
              what={`The boxes of ${pagesNamed(unread.pages)} could not be loaded`}
              why={unread.why}
              again={readAgain}
              againLabel="Load them again"
              testId="layout-failure"
            />
          ) : null}
        </fieldset>
        <PageScroller
          ref={scroller}
          pages={pages}
          image={image}
          boxes={boxes}
          onRange={onRange}
          onBoxActive={onBoxActive}
          onBoxChoose={onBoxChoose}
          onRegionChoose={onRegionChoose}
          explain={api.whyNot}
        />
      </div>

      <Dialog
        title="Saved specs"
        open={listOpen}
        onClose={() => {
          setListOpen(false);
          setAsking(null);
        }}
      >
        {asking !== null ? (
          <div className="ask" role="group" aria-labelledby="ask-title" data-testid="ask-unsaved">
            <h3 id="ask-title">The editor holds text that is not saved</h3>
            <p>
              Opening {asking.name ? <strong>{asking.name}</strong> : "this text"} replaces it. What
              should happen to your text?
            </p>
            <div className="ask-choices">
              <button type="button" className="button" autoFocus onClick={() => setAsking(null)}>
                Keep editing
              </button>
              <button type="button" className="button" onClick={() => openAndKeep(asking)}>
                Open, and keep my text as a draft
              </button>
              <button
                type="button"
                className="button"
                onClick={() =>
                  put(
                    asking,
                    `Opened ${asking.name || "the text set aside"}. Your text was discarded.`,
                  )
                }
              >
                Open, and discard my text
              </button>
            </div>
            <p className="quiet">
              A draft is kept in this browser, in the list below, until you delete it.
            </p>
          </div>
        ) : (
          <SavedSpecs
            specs={specs.shown?.output ?? NO_SPECS}
            loading={specs.shown === null && specs.pending}
            failure={specs.error?.message ?? null}
            again={refreshSpecs}
            kept={kept}
            onDropKept={(item) => {
              drop(item.id);
              announce("Draft deleted");
            }}
            onOpened={opened}
          />
        )}
      </Dialog>

      <Dialog title="Run on documents" open={runOpen} onClose={() => setRunOpen(false)}>
        <StartRun text={draft.text} name={draft.name.trim()} open={document.id} />
      </Dialog>
    </div>
  );
}

interface SavedProps {
  specs: readonly SpecRow[];
  loading: boolean;
  /** Why the list could not be loaded. What is listed is then from before. */
  failure: string | null;
  again: () => void;
  /** The texts set aside in this browser when a spec was opened over them. */
  kept: readonly Kept[];
  onDropKept: (item: Kept) => void;
  onOpened: (spec: Opening) => void;
}

/** How long a text is, without the empty lines at its end: "3 lines". */
function linesOf(text: string): string {
  const n = text.trimEnd() === "" ? 0 : text.trimEnd().split("\n").length;
  return `${n} ${n === 1 ? "line" : "lines"}`;
}

const when = (iso: string) =>
  new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

/** The saved specs, each with the buttons that open and delete it, and under them the texts
 * that were set aside. */
function SavedSpecs({ specs, loading, failure, again, kept, onDropKept, onOpened }: SavedProps) {
  const announce = useAnnounce();
  // What a "Delete it?" is open for: a saved spec by name, or a text set aside by its id.
  const [asking, setAsking] = useState<string | null>(null);
  // The row whose question was answered with "Keep": the keyboard goes back to its Delete.
  const [back, setBack] = useState<string | null>(null);
  const [failed, setFailed] = useState<{ name: string; text: string } | null>(null);
  const list = useRef<HTMLUListElement>(null);
  const drafts = useRef<HTMLUListElement>(null);

  const open = async (name: string) => {
    setFailed(null);
    try {
      onOpened({ ...(await api.spec(name)), saved: true });
    } catch (e) {
      setFailed({ name, text: `Not opened: ${message(e)}` });
    }
  };

  const remove = async (name: string) => {
    setFailed(null);
    try {
      await api.deleteSpec(name);
    } catch (e) {
      setFailed({ name, text: `Not deleted: ${message(e)}` });
      return;
    }
    setAsking(null);
    announce(`Deleted ${name}`);
    // The row is gone; the keyboard goes to the list it was in.
    list.current?.focus();
    again();
  };

  return (
    <>
      {failure !== null ? (
        <Failure
          what="The saved specs could not be loaded"
          why={failure}
          again={again}
          testId="specs-failure"
        />
      ) : null}
      {failure !== null && specs.length > 0 ? (
        <Old testId="old-specs">This list is from before the failure.</Old>
      ) : null}
      {loading ? <p className="quiet">Loading the saved specs.</p> : null}
      {!loading && failure === null && specs.length === 0 ? (
        <p className="quiet">No spec is saved yet. Name the spec and press Save.</p>
      ) : null}
      <ul
        className="saved"
        ref={list}
        tabIndex={-1}
        aria-label="Saved specs"
        data-stale={failure !== null}
      >
        {specs.map((spec) => (
          <li key={spec.name} className="saved-row">
            <span className="saved-name">{spec.name}</span>
            {asking === `spec:${spec.name}` ? (
              <>
                <span className="quiet">Delete it?</span>
                <button
                  key="yes"
                  type="button"
                  className="button"
                  autoFocus
                  aria-label={`Yes, delete ${spec.name}`}
                  onClick={() => void remove(spec.name)}
                >
                  Delete
                </button>
                <button
                  key="keep"
                  type="button"
                  className="button"
                  aria-label={`Keep ${spec.name}`}
                  onClick={() => {
                    setAsking(null);
                    setBack(`spec:${spec.name}`);
                  }}
                >
                  Keep
                </button>
              </>
            ) : (
              <>
                <button
                  key="open"
                  type="button"
                  className="button"
                  aria-label={`Open ${spec.name}`}
                  onClick={() => void open(spec.name)}
                >
                  Open
                </button>
                <button
                  key="delete"
                  type="button"
                  className="button"
                  aria-label={`Delete ${spec.name}`}
                  autoFocus={back === `spec:${spec.name}`}
                  onClick={() => {
                    setFailed(null);
                    setBack(null);
                    setAsking(`spec:${spec.name}`);
                  }}
                >
                  Delete
                </button>
              </>
            )}
            {failed?.name === spec.name ? (
              <p className="notice failure saved-failure" role="alert">
                {failed.text}
              </p>
            ) : null}
          </li>
        ))}
      </ul>
      {kept.length > 0 ? (
        <>
          <h3 id="kept-title">Drafts kept in this browser</h3>
          <p className="quiet">
            Text that was in the editor, unsaved, when a spec was opened over it. It is kept for
            this document until you delete it.
          </p>
          <ul className="saved" ref={drafts} tabIndex={-1} aria-labelledby="kept-title">
            {kept.map((item, index) => {
              const called = `the draft ${item.name || "without a name"} of ${when(item.kept)}`;
              return (
                <li key={item.id} className="saved-row" data-testid="kept-draft">
                  <span className="saved-name">
                    {item.name || "No name"}
                    <span className="quiet kept-when">
                      {when(item.kept)}, {linesOf(item.text)}
                    </span>
                  </span>
                  {asking === `kept:${item.id}` ? (
                    <>
                      <span className="quiet">Delete it?</span>
                      <button
                        key="yes"
                        type="button"
                        className="button"
                        autoFocus
                        aria-label={`Yes, delete ${called}`}
                        onClick={() => {
                          setAsking(null);
                          onDropKept(item);
                          drafts.current?.focus();
                        }}
                      >
                        Delete
                      </button>
                      <button
                        key="keep"
                        type="button"
                        className="button"
                        aria-label={`Keep ${called}`}
                        onClick={() => {
                          setAsking(null);
                          setBack(`kept:${item.id}`);
                        }}
                      >
                        Keep
                      </button>
                    </>
                  ) : (
                    <>
                      <button
                        key="open"
                        type="button"
                        className="button"
                        aria-label={`Open ${called}`}
                        data-kept={index}
                        onClick={() =>
                          onOpened({
                            name: item.name,
                            text: item.text,
                            saved: false,
                            kept: item.id,
                          })
                        }
                      >
                        Open
                      </button>
                      <button
                        key="delete"
                        type="button"
                        className="button"
                        aria-label={`Delete ${called}`}
                        autoFocus={back === `kept:${item.id}`}
                        onClick={() => {
                          setBack(null);
                          setAsking(`kept:${item.id}`);
                        }}
                      >
                        Delete
                      </button>
                    </>
                  )}
                </li>
              );
            })}
          </ul>
        </>
      ) : null}
    </>
  );
}
