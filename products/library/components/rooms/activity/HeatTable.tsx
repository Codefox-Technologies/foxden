import { formatDuration } from "@codefox/shared/format";
import { Person } from "@/packages/brand/react/Avatar";
import { Table, TBody, Td, Th, THead, Tr } from "@/packages/brand/react/Table";
import styles from "../activity.module.css";
import { HeatCell } from "./HeatCell";

/** The five shades of a heat view, from a little to the most anyone spent: linear in seconds, never blank for a second read. */
const STEPS = 5;
function stepOf(seconds: number, max: number): number {
  if (seconds <= 0 || max <= 0) return 0;
  return Math.min(STEPS, 1 + Math.floor(((STEPS - 1) * seconds) / max));
}

export const howLong = (seconds: number) => formatDuration(seconds, { minutes: seconds >= 120 });

export interface HeatRow {
  key: string;
  label: string;
  person?: boolean;
  detail?: string;
}

/** One hue, from the surface to the accent and on to ink, so it follows the theme rather than a hex. */
export function HeatTable({ caption, rows, columns, value, describe, max, corner }: {
  caption: string;
  rows: HeatRow[];
  columns: Array<{ key: string; title: string }>;
  value: (row: string, column: string) => number;
  describe: (row: HeatRow, column: { key: string; title: string }, seconds: number) => string;
  max: number;
  corner: string;
}) {
  return (
    <Table caption={caption} className={styles.heat} narrow wide>
      <THead>
        <Tr>
          <Th className={styles.heatCorner}>{corner}</Th>
          {columns.map((c) => (
            <Th key={c.key} className={styles.heatHead}>
              <span>{c.title}</span>
            </Th>
          ))}
        </Tr>
      </THead>
      <TBody>
        {rows.map((r) => (
          <Tr key={r.key}>
            <Th scope="row" className={styles.heatRowHead}>
              {r.person ? <Person name={r.label} detail={r.detail} /> : <span className={styles.heatPart}>{r.label}</span>}
            </Th>
            {columns.map((c) => {
              const s = value(r.key, c.key);
              return (
                <Td key={c.key} className={styles.heatTd}>
                  <HeatCell step={stepOf(s, max)} value={howLong(s)} detail={describe(r, c, s)} />
                </Td>
              );
            })}
          </Tr>
        ))}
      </TBody>
    </Table>
  );
}

export function HeatKey({ max }: { max: number }) {
  return (
    <div className={styles.heatKey}>
      <span>Less</span>
      <span className={styles.heatRamp} aria-hidden="true">
        {Array.from({ length: STEPS }, (_, i) => (
          <span key={i} className={styles.heatSwatch} data-step={i + 1} />
        ))}
      </span>
      <span>More (the most anyone read here: {howLong(max)})</span>
    </div>
  );
}
