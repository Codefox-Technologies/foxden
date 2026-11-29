import type { ReactNode } from "react";
import { ScopeLine } from "@/packages/brand/react/Frame";
import { Chip } from "@/packages/brand/react/controls";
import { Dot } from "@/packages/brand/react/Marks";
import { Icon } from "@/packages/brand/react/icons";
import type { Led as LedReading, Tone } from "./readiness";
import styles from "./Instruments.module.css";

// A reading's tone as the library's marks (canon §6): working is success, a fault is danger, a warning needs doing,
// off is the neutral grey — never the accent, which is not a status.
const DOT = { on: "success", off: "neutral", warn: "attention", danger: "urgent" } as const;
const CHIP = { on: "success", off: "quiet", warn: "warning", danger: "danger" } as const;

/** A state's mark, always beside its word. */
export function Led({ tone }: { tone: Tone }) {
  return <Dot tone={DOT[tone]} data-led={tone} />;
}

/** What a section counts, in its head band: the figure and its words, then the detail. */
export function Readout({ tone, value, unit, label, detail }: { tone?: Tone; value: ReactNode; unit?: string; label: ReactNode; detail?: ReactNode }) {
  return <ScopeLine icon={tone === "warn" || tone === "danger" ? <Icon name="alert" size={14} /> : undefined} scope={<>{value}{unit}</>}><span>{label}</span>{detail && <> · <span>{detail}</span></>}</ScopeLine>;
}

/** A number's readiness: four states, each a chip with its word. */
export function ReadinessStrip({ leds, label }: { leds: LedReading[]; label: string }) {
  return <ul className={styles.strip} aria-label={label}>
    {leds.map(led => <li key={led.key} data-tone={led.tone}><Chip tone={CHIP[led.tone]}><span>{led.label} <b>{led.value}</b></span></Chip></li>)}
  </ul>;
}
