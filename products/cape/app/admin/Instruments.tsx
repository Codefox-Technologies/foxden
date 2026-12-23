import type { ReactNode } from "react";
import { ScopeLine } from "@/packages/brand/react/Frame";
import { Dot } from "@/packages/brand/react/Marks";
import { Icon } from "@/packages/brand/react/icons";
import type { Tone } from "./readiness";

// Never the accent: it is not a status.
const DOT = { on: "success", off: "neutral", warn: "attention", danger: "urgent" } as const;

export function Led({ tone }: { tone: Tone }) {
  return <Dot tone={DOT[tone]} data-led={tone} />;
}

export function Readout({ tone, value, unit, label, detail }: { tone?: Tone; value: ReactNode; unit?: string; label: ReactNode; detail?: ReactNode }) {
  return <ScopeLine icon={tone === "warn" || tone === "danger" ? <Icon name="alert" size={14} /> : undefined} scope={<>{value}{unit}</>}><span>{label}</span>{detail && <> · <span>{detail}</span></>}</ScopeLine>;
}
