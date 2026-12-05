import { describe, expect, it } from "vite-plus/test";

import { fieldName, insertLocator } from "./insertLocator.ts";
import type { Entry } from "./insertLocator.ts";

const LABEL: Entry[] = [["label", "Total due"]];
const CELL: Entry[] = [["cell", "{table: p1t0, row: 5, column: 2}"]];

/** Insert at the place of `|` in `text`, and show the cursor of the result as `|` too. */
const at = (text: string, entries: Entry[] = LABEL, hint = "Total due") => {
  const cursor = text.indexOf("|");
  const out = insertLocator(text.replace("|", ""), cursor, entries, hint);
  if ("problem" in out) return out.problem;
  return `${out.text.slice(0, out.cursor)}|${out.text.slice(out.cursor)}`;
};

describe("a locator written into the field under the cursor", () => {
  it("fills a field that has only its name", () => {
    expect(at("fields:\n  total:|\n")).toBe("fields:\n  total: { label: Total due }|\n");
    expect(at("fields:\n  tot|al: # the sum\n")).toBe(
      "fields:\n  total: { label: Total due } # the sum|\n",
    );
  });

  it("replaces the locator of a field on one line and keeps its other keys", () => {
    expect(at('fields:\n  total: { label: "Sum, net", type: money GBP }|\n')).toBe(
      "fields:\n  total: { label: Total due, type: money GBP }|\n",
    );
    expect(
      at("fields:\n  a: { label: A }\n  qty: { label: SV-FIT, column: Qty, type: integer }|", CELL),
    ).toBe(
      "fields:\n  a: { label: A }\n  qty: { cell: {table: p1t0, row: 5, column: 2}, type: integer }|",
    );
    // A region in brackets and a comment after the braces.
    expect(at("fields:\n  s: { region: { page: 1, box: [1, 2, 3, 4] }, pages: 1 } # here|\n")).toBe(
      "fields:\n  s: { label: Total due, pages: 1 } # here|\n",
    );
  });

  it("takes the keys the locator sets, such as pages and type, from the locator", () => {
    const entries: Entry[] = [
      ["label", "Due"],
      ["type", "date"],
      ["pages", "2"],
    ];
    expect(at("fields:\n  due: { label: Old, type: text, pages: 1, absent: [x] }|", entries)).toBe(
      "fields:\n  due: { label: Due, type: date, pages: 2, absent: [x] }|",
    );
  });

  it("replaces the locator of a field written as a block, with the lines under it", () => {
    const text = [
      "fields:",
      "  lines:",
      "    # the items",
      "    records:",
      "      header: { qty: Qty }",
      "      stop: [Subtotal]",
      "    columns: { qty: integer }|",
      "  total: { label: Total }",
      "",
    ].join("\n");
    expect(at(text, CELL)).toBe(
      [
        "fields:",
        "  lines:",
        "    # the items",
        "    cell: {table: p1t0, row: 5, column: 2}|",
        "    columns: { qty: integer }",
        "  total: { label: Total }",
        "",
      ].join("\n"),
    );
  });

  it("finds the field from any line of its block", () => {
    const text =
      "fields:\n  total:\n    label: Total\n    ty|pe: money GBP\n  other: { label: O }\n";
    expect(at(text)).toBe(
      "fields:\n  total:\n    label: Total due|\n    type: money GBP\n  other: { label: O }\n",
    );
  });

  it("writes into a field of a group, and leaves the group alone", () => {
    const text = "fields:\n  shipping:\n    fields:\n      method: { label: Ship| via }\n";
    expect(at(text)).toBe(
      "fields:\n  shipping:\n    fields:\n      method: { label: Total due }|\n",
    );
  });

  it("makes a new field on an empty line under fields", () => {
    expect(at("name: x\nfields:\n  number: { label: No }\n|\n")).toBe(
      "name: x\nfields:\n  number: { label: No }\n  total_due: { label: Total due }|\n",
    );
    expect(at("fields:\n|")).toBe("fields:\n  total_due: { label: Total due }|");
    // A name that is taken gets a number.
    expect(at("fields:\n  total_due: { label: A }\n  |")).toBe(
      "fields:\n  total_due: { label: A }\n  total_due_2: { label: Total due }|",
    );
    // Under a field written as a block, the new field stands beside it.
    expect(at("fields:\n  a:\n    label: A\n|")).toBe(
      "fields:\n  a:\n    label: A\n  total_due: { label: Total due }|",
    );
  });

  it("starts a spec in an empty editor", () => {
    expect(at("|")).toBe("fields:\n  total_due: { label: Total due }|\n");
    expect(at("  \n|")).toBe("fields:\n  total_due: { label: Total due }|\n");
  });

  it("changes nothing where there is no field, and says why", () => {
    const where = "Put the cursor on a field, or on an empty line under fields:.";
    expect(at("na|me: x\nfields:\n  a: { label: A }\n")).toBe(where);
    expect(at("name: x\nfi|elds:\n  a: { label: A }\n")).toBe(where);
    expect(at("name: x\n|\nfields:\n  a: { label: A }\n")).toBe(where);
    expect(at("fields:\n  a: jus|t text\n")).toBe(
      "The line of a holds a value, not a field with a locator.",
    );
    expect(at("fields:\n  a: { label: A,|\n    type: date }\n")).toBe(
      "The field a is written over several lines in braces. Put it on one line first.",
    );
  });

  it("says which field it wrote and whether it made it", () => {
    const filled = insertLocator("fields:\n  total:\n", 12, LABEL, "x");
    expect(filled).toMatchObject({ field: "total", made: false });
    const made = insertLocator("fields:\n", 8, LABEL, "Total due");
    expect(made).toMatchObject({ field: "total_due", made: true });
  });
});

describe("the name of a new field", () => {
  it("is made of the letters and digits of its hint", () => {
    expect(fieldName("Invoice No.", new Set())).toBe("invoice_no");
    expect(fieldName("VAT (20%)", new Set())).toBe("vat_20");
    expect(fieldName("2 February", new Set())).toBe("f_2_february");
    expect(fieldName("—", new Set())).toBe("field");
    expect(fieldName("Größe", new Set(["grosse"]))).toBe("gro_e");
  });
});
