// A field's outcome as every screen shows it: its status, value and message, and under a
// records field the table of its cells. The spec editor and a run share it.
import type { FieldOut } from "../api/client.ts";
import type { FieldGroup } from "../lib/fields.ts";
import { formatValue } from "../lib/format.ts";

export const TONE: Record<FieldOut["status"], "good" | "warn" | "bad"> = {
  extracted: "good",
  ambiguous: "warn",
  incomplete: "warn",
  unconfirmed: "warn",
  missing: "bad",
  invalid: "bad",
};
export const TONE_COLOR = {
  good: "var(--page-good)",
  warn: "var(--page-warn)",
  bad: "var(--page-bad)",
};
// A status is never told by colour alone: a cell that is not plainly extracted carries a mark.
export const MARK = { good: "", warn: "?", bad: "!" };

export const shownValue = (field: FieldOut) => formatValue(field.value) || field.printed || "";

interface ItemProps {
  group: FieldGroup;
  selected: string | null;
  onSelect: (path: string) => void;
  onHover?: (path: string | null) => void;
}

export function FieldItem({ group, selected, onSelect, onHover }: ItemProps) {
  const { field, columns, records } = group;
  const value = formatValue(field.value);
  return (
    <li className="fielditem">
      <button
        type="button"
        className="fieldrow"
        data-path={field.path}
        aria-pressed={selected === field.path}
        onClick={() => onSelect(field.path)}
        onPointerEnter={() => onHover?.(field.path)}
        onPointerLeave={() => onHover?.(null)}
        onFocus={() => onHover?.(field.path)}
        onBlur={() => onHover?.(null)}
      >
        <span className="fieldrow-top">
          <span className="fieldname">{field.path}</span>
          <span className="tag" data-tone={TONE[field.status]}>
            {field.status}
          </span>
        </span>
        {value !== "" ? <span className="fieldvalue">{value}</span> : null}
        {field.message ? <span className="fieldmessage">{field.message}</span> : null}
        {(field.suggestions ?? []).map((suggestion) => (
          <span key={suggestion} className="fieldmessage">
            Close to it: {suggestion}
          </span>
        ))}
      </button>
      {records.length > 0 ? (
        <div
          className="records-wrap"
          tabIndex={0}
          role="group"
          aria-label={`Records of ${field.path}`}
        >
          <table className="records">
            <thead>
              <tr>
                {columns.map((column) => (
                  <th key={column} scope="col">
                    {column}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {records.map((cells, r) => (
                <tr key={r}>
                  {cells.map((cell, c) => (
                    <td key={columns[c]}>
                      {cell ? (
                        <button
                          type="button"
                          className="cellbutton"
                          data-path={cell.path}
                          data-tone={TONE[cell.status]}
                          aria-pressed={selected === cell.path}
                          // The whole of it for a screen reader: where the cell is, what it
                          // holds, its status and what the library said about it.
                          aria-label={`${columns[c]}, row ${r + 1}: ${
                            shownValue(cell) || "no value"
                          }, ${cell.status}${cell.message ? `. ${cell.message}` : ""}`}
                          title={
                            cell.status === "extracted" ? undefined : cell.message || cell.status
                          }
                          onClick={() => onSelect(cell.path)}
                        >
                          {MARK[TONE[cell.status]] !== "" ? (
                            <span className="cellmark" aria-hidden="true">
                              {MARK[TONE[cell.status]]}
                            </span>
                          ) : null}
                          {shownValue(cell) || cell.status}
                        </button>
                      ) : null}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </li>
  );
}
