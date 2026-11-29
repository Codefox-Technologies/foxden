"use client";
import type { FieldProps } from "./types";

type MatrixRecord = Record<string, string | string[]>;

function asRecord(value: FieldProps["value"]): MatrixRecord {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as MatrixRecord : {};
}

// The §5 value is { [rowId]: columnId | columnId[] } — exactly the two shapes the core
// validator accepts per row (validators.ts "matrix"). The schema's `multiple` flag is the
// multi signal: it decides which shape this widget writes (checkbox arrays vs radio strings).
export default function MatrixField({ field, value, onChange, error, required, id }: FieldProps) {
  const record = asRecord(value);
  const rows = field.rows ?? [];
  const columns = field.columns ?? [];
  const describedById = error ? `${id}-error` : field.hint ? `${id}-hint` : undefined;
  // Read uniformly: a seeded row may carry either §5 shape whatever the mode.
  const rowSelection = (rowId: string): string[] => {
    const v = record[rowId];
    return Array.isArray(v) ? v : typeof v === "string" ? [v] : [];
  };
  const setCell = (rowId: string, columnId: string, checked: boolean) => {
    if (!field.multiple) { onChange({ ...record, [rowId]: columnId }); return; }
    const current = rowSelection(rowId);
    const nextRow = checked ? [...current, columnId] : current.filter((c) => c !== columnId);
    const next = { ...record };
    if (nextRow.length === 0) delete next[rowId]; else next[rowId] = nextRow;
    onChange(next); // an all-cleared matrix reads as empty again
  };
  return (
    // Real table semantics on a per-row input group: the shell's <span id="…-label"> names
    // the table (matrix rides the isGroupField route), scope headers wire cell context for
    // AT, and the wrapper scrolls sideways so narrow screens never squash the columns.
    <div className="pf-matrix">
      <table aria-labelledby={`${id}-label`} aria-describedby={describedById}>
        <thead>
          <tr>
            <td />
            {columns.map((column) => <th key={column.id} scope="col">{column.label}</th>)}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, rowIndex) => (
            <tr key={row.id}>
              <th scope="row">{row.label}</th>
              {columns.map((column, columnIndex) => (
                <td key={column.id}>
                  {/* the label + text exist for narrow widths, where each row stacks into a
                      group of pills that must say which column they are (styles.css) */}
                  <label className="pf-matrix-cell">
                  <input type={field.multiple ? "checkbox" : "radio"}
                    id={rowIndex === 0 && columnIndex === 0 ? id : undefined} // first cell wears the shell id — error focus targets it
                    name={`${field.id}:${row.id}`} // one group per row: Tab moves rows, arrows move within one
                    checked={rowSelection(row.id).includes(column.id)}
                    aria-label={`${row.label}: ${column.label}`}
                    aria-invalid={!!error} aria-required={required}
                    onChange={(e) => setCell(row.id, column.id, e.target.checked)} />
                  <span className="pf-matrix-cell-text" aria-hidden="true">{column.label}</span>
                  </label>
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
