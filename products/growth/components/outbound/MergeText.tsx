import { Fragment } from "react";
import { Chip } from "@/packages/brand/react/controls";
import { MERGE_FIELDS, type MergeField } from "@/lib/outbound/definition";
import { MERGE_FIELD_WORDS } from "@/lib/outbound/words";

const FIELD = /\{\{\s*([a-z_]+)\s*(?:\|([^}]*))?\}\}/gi;

/** Never the raw braces. The fallback is in the tooltip. */
export function MergeText({ text, tone = "accent" }: { text: string; /** "warning" for fields a person has no value for. */ tone?: "accent" | "warning" }) {
  const parts: Array<string | { field: string; fallback: string | null }> = [];
  let at = 0;
  for (const m of text.matchAll(FIELD)) {
    if (m.index! > at) parts.push(text.slice(at, m.index));
    parts.push({ field: m[1]!.toLowerCase(), fallback: m[2]?.trim() || null });
    at = m.index! + m[0].length;
  }
  if (at < text.length) parts.push(text.slice(at));
  return (
    <>
      {parts.map((p, i) => {
        if (typeof p === "string") return <Fragment key={i}>{p}</Fragment>;
        const label = (MERGE_FIELDS as readonly string[]).includes(p.field) ? MERGE_FIELD_WORDS[p.field as MergeField] : p.field;
        return (
          <Chip key={i} tone={tone} size="sm" className="growth-merge" title={p.fallback ? `${label}, or "${p.fallback}" when they have none` : label}>
            {label}
          </Chip>
        );
      })}
    </>
  );
}
