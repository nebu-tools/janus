// Writes a locator into the spec's text, into the field the cursor is in.
//
// A spec is YAML that a person wrote, with their comments and their layout, so the text is
// changed line by line and never parsed and written out again. The field under the cursor is
// the key right under a `fields:` key that the cursor's line belongs to. Its locator keys are
// replaced and its other keys, such as `type` and `columns`, stay. On an empty line under
// `fields:` a new field is written. Anywhere else nothing is changed, and the reason is given.

/** A key of a field with its value as YAML: ["label", "Total due"]. */
export type Entry = readonly [key: string, value: string];

export type Inserted =
  | { text: string; cursor: number; field: string; made: boolean }
  | { problem: string };

const LOCATOR_KEYS = new Set(["label", "column", "cell", "records", "section", "under", "region"]);
const KEY = /^(\s*)([A-Za-z_][\w-]*):(.*)$/;

interface Line {
  text: string;
  indent: number;
  blank: boolean;
}

const read = (text: string): Line[] =>
  text.split("\n").map((line) => ({
    text: line,
    indent: line.length - line.trimStart().length,
    blank: line.trim() === "",
  }));

/** The line that holds the key a line belongs to: the nearest line above with less indent. */
function parentOf(lines: readonly Line[], index: number, indent: number): number {
  for (let i = index - 1; i >= 0; i--) {
    const line = lines[i]!;
    if (!line.blank && !line.text.trimStart().startsWith("#") && line.indent < indent) return i;
  }
  return -1;
}

const keyOf = (line: Line | undefined) => (line ? (KEY.exec(line.text)?.[2] ?? null) : null);

/** The end of a field's block: the first line after `index` that is not indented under it. */
function blockEnd(lines: readonly Line[], index: number): number {
  const indent = lines[index]!.indent;
  let end = index + 1;
  for (let i = index + 1; i < lines.length; i++) {
    const line = lines[i]!;
    if (line.blank) continue;
    if (line.indent <= indent) break;
    end = i + 1;
  }
  return end;
}

/** The parts of a flow mapping `{ a: 1, b: [x, y] }`, split at its own commas. Null when the
 * braces do not close on the line. `rest` is what follows the closing brace. */
function flowParts(body: string): { parts: string[]; rest: string } | null {
  const open = body.indexOf("{");
  if (open < 0 || body.slice(0, open).trim() !== "") return null;
  const parts: string[] = [];
  let depth = 0;
  let quote = "";
  let from = open + 1;
  for (let i = open; i < body.length; i++) {
    const ch = body[i]!;
    if (quote !== "") {
      if (ch === "\\" && quote === '"') i++;
      else if (ch === quote) quote = "";
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === "{" || ch === "[") depth++;
    else if (ch === "}" || ch === "]") {
      depth--;
      if (depth === 0) {
        const last = body.slice(from, i).trim();
        if (last !== "") parts.push(last);
        return { parts, rest: body.slice(i + 1) };
      }
    } else if (ch === "," && depth === 1) {
      parts.push(body.slice(from, i).trim());
      from = i + 1;
    }
  }
  return null;
}

const written = (entries: readonly Entry[]) =>
  entries.map(([key, value]) => `${key}: ${value}`).join(", ");

/** A name for a new field, from the words of its locator: "Total due" gives `total_due`. */
export function fieldName(hint: string, taken: ReadonlySet<string>): string {
  const base =
    hint
      .normalize("NFKD")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 40) || "field";
  const start = /^[a-z_]/.test(base) ? base : `f_${base}`;
  let name = start;
  for (let n = 2; taken.has(name); n++) name = `${start}_${n}`;
  return name;
}

/**
 * `text` with the locator `entries` written into the field at `cursor`. `hint` names a new
 * field when the cursor is on an empty line.
 */
export function insertLocator(
  text: string,
  cursor: number,
  entries: readonly Entry[],
  hint: string,
): Inserted {
  const replaced = new Set([...LOCATOR_KEYS, ...entries.map(([key]) => key)]);
  const done = (lines: readonly Line[], at: number, field: string, made: boolean): Inserted => {
    const out = lines.map((line) => line.text);
    const cursorAt = out.slice(0, at).reduce((n, line) => n + line.length + 1, 0);
    return { text: out.join("\n"), cursor: cursorAt + out[at]!.length, field, made };
  };

  if (text.trim() === "") {
    const name = fieldName(hint, new Set());
    const fresh = `fields:\n  ${name}: { ${written(entries)} }\n`;
    return { text: fresh, cursor: fresh.length - 1, field: name, made: true };
  }

  const lines = read(text);
  const at = text.slice(0, cursor).split("\n").length - 1;
  const here = lines[at]!;

  if (here.blank) {
    // An empty line: a new field, when the line above it is under `fields:`.
    let above = at - 1;
    while (above >= 0 && lines[above]!.blank) above--;
    let sibling = above;
    while (sibling >= 0) {
      const parent = parentOf(lines, sibling, lines[sibling]!.indent);
      if (keyOf(lines[sibling]) === "fields" && above === sibling) break;
      if (parent >= 0 && keyOf(lines[parent]) === "fields") break;
      sibling = parent;
    }
    if (sibling < 0) {
      return { problem: "Put the cursor on a field, or on an empty line under fields:." };
    }
    const opens = keyOf(lines[sibling]) === "fields" && above === sibling;
    const parent = opens ? sibling : parentOf(lines, sibling, lines[sibling]!.indent);
    const indent = opens ? lines[sibling]!.indent + 2 : lines[sibling]!.indent;
    const taken = new Set<string>();
    for (let i = parent + 1; i < blockEnd(lines, parent); i++) {
      const name = lines[i]!.indent === indent ? keyOf(lines[i]) : null;
      if (name !== null) taken.add(name);
    }
    const name = fieldName(hint, taken);
    const next = [...lines];
    next[at] = { ...here, text: `${" ".repeat(indent)}${name}: { ${written(entries)} }` };
    return done(next, at, name, true);
  }

  // The field: the cursor's line or the nearest line above it that is a key under `fields:`.
  let field = at;
  for (;;) {
    const parent = parentOf(lines, field, lines[field]!.indent);
    if (parent < 0)
      return { problem: "Put the cursor on a field, or on an empty line under fields:." };
    if (keyOf(lines[parent]) === "fields" && keyOf(lines[field]) !== null) break;
    field = parent;
  }
  const head = lines[field]!;
  const [, indent = "", name = "", after = ""] = KEY.exec(head.text) ?? [];
  const end = blockEnd(lines, field);
  const body = after.trim();

  if (body.startsWith("{")) {
    const flow = flowParts(after);
    if (flow === null) {
      return {
        problem: `The field ${name} is written over several lines in braces. Put it on one line first.`,
      };
    }
    const kept = flow.parts.filter((part) => !replaced.has(/^([\w-]+)\s*:/.exec(part)?.[1] ?? ""));
    const all = [written(entries), ...kept].join(", ");
    const next = [...lines];
    next[field] = { ...head, text: `${indent}${name}: { ${all} }${flow.rest}` };
    return done(next, field, name, false);
  }

  if (body !== "" && !body.startsWith("#")) {
    return { problem: `The line of ${name} holds a value, not a field with a locator.` };
  }

  const children = lines.slice(field + 1, end);
  const first = children.find((line) => !line.blank && !line.text.trimStart().startsWith("#"));
  if (first === undefined) {
    // A name with nothing under it yet.
    const comment = body === "" ? "" : ` ${body}`;
    const next = [...lines];
    next[field] = { ...head, text: `${indent}${name}: { ${written(entries)} }${comment}` };
    return done(next, field, name, false);
  }

  // A field written as a block: its locator keys go, with the lines under them, and the new
  // ones take the place of the first.
  const childIndent = first.indent;
  const keptLines: Line[] = [];
  let place = -1;
  let dropping = false;
  for (const line of children) {
    const direct = !line.blank && line.indent === childIndent;
    if (direct) {
      dropping = replaced.has(keyOf(line) ?? "");
      if (dropping && place < 0) place = keptLines.length;
    }
    if (!dropping) keptLines.push(line);
  }
  const added = entries.map(([key, value]) => ({
    text: `${" ".repeat(childIndent)}${key}: ${value}`,
    indent: childIndent,
    blank: false,
  }));
  if (place < 0) place = 0;
  const block = [...keptLines.slice(0, place), ...added, ...keptLines.slice(place)];
  const next = [...lines.slice(0, field + 1), ...block, ...lines.slice(end)];
  return done(next, field + place + added.length, name, false);
}
