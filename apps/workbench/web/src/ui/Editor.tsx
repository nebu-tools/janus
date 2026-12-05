// The spec editor: CodeMirror 6 with YAML highlighting and a mark on the line that fails.
import { indentWithTab } from "@codemirror/commands";
import { yaml } from "@codemirror/lang-yaml";
import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { lintGutter, setDiagnostics } from "@codemirror/lint";
import type { Extension, Text } from "@codemirror/state";
import { EditorView, keymap, placeholder } from "@codemirror/view";
import { tags } from "@lezer/highlight";
import { basicSetup } from "codemirror";
import { useEffect, useImperativeHandle, useRef } from "react";
import type { Ref } from "react";

export interface Problem {
  message: string;
  /** From 1. Without a line the message belongs to the whole spec. */
  line: number | null;
}

/** A change to the whole text, worked out from the text and the cursor. */
export type Change<T> = (
  text: string,
  cursor: number,
) => (T & { text: string; cursor: number }) | T;

export interface EditorHandle {
  /** Change the text where the cursor is. `change` returns the new text and cursor, or
   * anything else to change nothing; what it returns is handed back. The change can be undone
   * like typing. */
  change<T extends object>(change: Change<T>): T;
  /** Bring a line into view, put the cursor on it and give the editor the keyboard. */
  goToLine(line: number): void;
}

interface Props {
  ref?: Ref<EditorHandle>;
  value: string;
  onChange: (text: string) => void;
  problem: Problem | null;
  label: string;
  placeholder: string;
}

// Colours come from the page's variables, so the editor follows light and dark with it.
const highlight = HighlightStyle.define([
  { tag: [tags.propertyName, tags.definition(tags.propertyName)], color: "var(--ink)" },
  { tag: [tags.string, tags.content, tags.special(tags.string)], color: "var(--moss-text)" },
  { tag: [tags.number, tags.bool, tags.null, tags.atom], color: "var(--marmalade-text)" },
  { tag: [tags.comment, tags.lineComment], color: "var(--ink-3)", fontStyle: "italic" },
  { tag: [tags.punctuation, tags.separator, tags.bracket, tags.meta], color: "var(--ink-3)" },
  { tag: tags.keyword, color: "var(--jam-text)" },
]);

const theme = EditorView.theme({
  "&": { height: "100%", fontSize: "13px", backgroundColor: "transparent", color: "var(--ink)" },
  "&.cm-focused": { outline: "none" },
  ".cm-scroller": {
    fontFamily: "var(--mono)",
    lineHeight: "1.65",
    overflow: "auto",
  },
  ".cm-content": { padding: "12px 0", caretColor: "var(--ink)" },
  ".cm-cursor": { borderLeftColor: "var(--ink)" },
  ".cm-gutters": {
    backgroundColor: "transparent",
    color: "var(--ink-3)",
    border: "none",
  },
  ".cm-activeLine": { backgroundColor: "var(--wash)" },
  ".cm-activeLineGutter": { backgroundColor: "var(--wash)", color: "var(--ink-2)" },
  "&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground":
    { backgroundColor: "var(--selection)" },
  ".cm-placeholder": { color: "var(--ink-3)" },
  ".cm-lintRange-error": {
    backgroundImage: "none",
    textDecoration: "underline wavy var(--jam)",
    textUnderlineOffset: "3px",
  },
  ".cm-lint-marker-error": {
    content: "''",
    width: "8px",
    height: "8px",
    marginTop: "7px",
    borderRadius: "50%",
    backgroundColor: "var(--jam)",
  },
  ".cm-tooltip": {
    border: "1px solid var(--rule)",
    backgroundColor: "var(--raised)",
    color: "var(--ink)",
  },
  ".cm-diagnostic-error": { borderLeftColor: "var(--jam)" },
  // The line an error names: a bar at its left edge, beside the mark in the gutter.
  ".cm-line:has(.cm-lintRange-error)": { boxShadow: "inset 3px 0 0 var(--jam)" },
  ".cm-panels": { backgroundColor: "var(--raised)", color: "var(--ink)" },
});

// Text from an input method, a dictation tool or an on-screen keyboard arrives as a
// composition. In Firefox, a composition over a selection of more than one line first deletes
// the lines, and the editor then loses the text that was composed: the lines are gone and
// nothing stands in their place. This extension notes the text and the cursor as a composition
// starts. When the composition has ended and the editor holds that text unchanged, the composed
// text is missing, and it is put in at the cursor.
function keepComposedText(): Extension {
  let start: { doc: Text; at: number; changed: boolean } | null = null;
  return [
    EditorView.domEventHandlers({
      compositionstart(_event, view) {
        const { from, to } = view.state.selection.main;
        start = from === to ? { doc: view.state.doc, at: from, changed: false } : null;
        return false;
      },
      compositionend(event, view) {
        const began = start;
        const composed = event.data;
        start = null;
        if (began === null || composed === "") return false;
        // The editor reads the composed text from the page shortly after this event.
        setTimeout(() => {
          if (began.changed || !view.state.doc.eq(began.doc)) return;
          view.dispatch({
            changes: { from: began.at, insert: composed },
            selection: { anchor: began.at + composed.length },
            userEvent: "input.type.compose",
          });
        }, 80);
        return false;
      },
    }),
    EditorView.updateListener.of((update) => {
      if (update.docChanged && start !== null) start.changed = true;
    }),
  ];
}

export function Editor(props: Props) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const onChange = useRef(props.onChange);
  onChange.current = props.onChange;

  useEffect(() => {
    if (!host.current) return;
    const editor = new EditorView({
      parent: host.current,
      doc: props.value,
      extensions: [
        basicSetup,
        keymap.of([indentWithTab]),
        yaml(),
        syntaxHighlighting(highlight),
        lintGutter(),
        EditorView.lineWrapping,
        theme,
        placeholder(props.placeholder),
        EditorView.contentAttributes.of({ "aria-label": props.label }),
        keepComposedText(),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) onChange.current(update.state.doc.toString());
        }),
      ],
    });
    view.current = editor;
    return () => {
      editor.destroy();
      view.current = null;
    };
    // The editor is made once; later values arrive through the effect below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Text set from outside, such as a saved spec being opened.
  useEffect(() => {
    const editor = view.current;
    if (editor && editor.state.doc.toString() !== props.value) {
      editor.dispatch({
        changes: { from: 0, to: editor.state.doc.length, insert: props.value },
      });
    }
  }, [props.value]);

  useImperativeHandle(
    props.ref,
    () => ({
      change(change) {
        const editor = view.current;
        if (!editor) return change("", 0);
        const out = change(editor.state.doc.toString(), editor.state.selection.main.head);
        if ("text" in out && typeof out.text === "string" && "cursor" in out) {
          editor.dispatch({
            changes: { from: 0, to: editor.state.doc.length, insert: out.text },
            selection: { anchor: out.cursor },
            scrollIntoView: true,
            userEvent: "input",
          });
          editor.focus();
        }
        return out;
      },
      goToLine(line) {
        const editor = view.current;
        if (!editor) return;
        const at = editor.state.doc.line(Math.max(1, Math.min(line, editor.state.doc.lines)));
        editor.dispatch({
          selection: { anchor: at.to },
          effects: EditorView.scrollIntoView(at.from, { y: "center" }),
        });
        editor.focus();
      },
    }),
    [],
  );

  const line = props.problem?.line ?? null;
  const text = props.problem?.message ?? "";
  useEffect(() => {
    const editor = view.current;
    if (!editor) return;
    const { doc } = editor.state;
    if (line === null || line < 1) {
      editor.dispatch(setDiagnostics(editor.state, []));
      return;
    }
    // A line the text does not have is never marked past its end: the last line is.
    const at = doc.line(Math.min(line, doc.lines));
    const from = at.from + (at.text.length - at.text.trimStart().length);
    editor.dispatch(
      setDiagnostics(editor.state, [
        { from, to: Math.max(at.to, from), severity: "error", message: text },
      ]),
    );
  }, [line, text, props.value]);

  // The line an error names is brought into view when the error appears or moves to another
  // line. While a person types in the editor the view stays where they type: the line is
  // marked, and the message beside the results has a button that goes to it.
  useEffect(() => {
    const editor = view.current;
    if (!editor || line === null || line < 1 || editor.hasFocus) return;
    const at = editor.state.doc.line(Math.min(line, editor.state.doc.lines));
    editor.dispatch({ effects: EditorView.scrollIntoView(at.from, { y: "center" }) });
  }, [line]);

  return <div ref={host} className="editor" />;
}
