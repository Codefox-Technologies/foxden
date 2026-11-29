"use client";

import { useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { Field, Input, Select, Textarea } from "@/components/ui";
import { toSlug } from "@/common/slug";
import { SIGNAL_PACK_FAMILIES, type AcquisitionSignalPack } from "@/modules/acquisition/sectors";

const FAMILY_LABEL: Record<AcquisitionSignalPack["family"], string> = {
  account_fit: "Account fit",
  pain_intent: "Pain and intent",
  timing_momentum: "Timing",
  technical_fit: "Technical fit",
  engagement: "Engagement",
  eligibility: "Eligibility (rules out)",
};

interface ConceptDraft {
  key?: string;
  label: string;
  terms: string;
  maximumPoints: number;
  negative: boolean;
}
interface PackDraft {
  key?: string;
  label: string;
  description: string;
  family: AcquisitionSignalPack["family"];
  searchesJobs: boolean;
  concepts: ConceptDraft[];
}

const draftOf = (pack: AcquisitionSignalPack): PackDraft => ({
  key: pack.key,
  label: pack.label,
  description: pack.description,
  family: pack.family,
  searchesJobs: Boolean(pack.searchesJobs),
  concepts: pack.concepts.map((c) => ({ key: c.key, label: c.label, terms: c.terms.join(", "), maximumPoints: c.maximumPoints, negative: Boolean(c.negative) })),
});
const newConcept = (): ConceptDraft => ({ label: "", terms: "", maximumPoints: 10, negative: false });

/** A key of its own: the one it was saved under, else made from its name, never one a sibling has. */
function keyFor(saved: string | undefined, label: string, taken: Set<string>, fallback: string): string {
  if (saved) return saved;
  const base = toSlug(label) || fallback;
  let key = base;
  for (let n = 2; taken.has(key); n++) key = `${base}_${n}`;
  return key;
}

/** The packs as the campaign stores them, for the form's hidden field. */
function serialise(packs: PackDraft[]): AcquisitionSignalPack[] {
  const packKeys = new Set(packs.flatMap((p) => (p.key ? [p.key] : [])));
  return packs.map((p) => {
    const key = keyFor(p.key, p.label, packKeys, "pack");
    packKeys.add(key);
    const conceptKeys = new Set(p.concepts.flatMap((c) => (c.key ? [c.key] : [])));
    return {
      key,
      label: p.label.trim(),
      description: p.description.trim(),
      family: p.family,
      ...(p.searchesJobs ? { searchesJobs: true } : {}),
      concepts: p.concepts.map((c) => {
        const conceptKey = keyFor(c.key, c.label, conceptKeys, "concept");
        conceptKeys.add(conceptKey);
        return {
          key: conceptKey,
          label: c.label.trim(),
          terms: [...new Set(c.terms.split(/[\n,]/).map((t) => t.trim().toLowerCase()).filter(Boolean))],
          maximumPoints: c.negative ? 0 : c.maximumPoints,
          ...(c.negative ? { negative: true } : {}),
        };
      }),
    };
  });
}

/**
 * The campaign's signal packs, edited where the campaign is (configuration
 * plan, Later, PART-01): what it scores a prospect against, each pack a family
 * of concepts, each concept the terms that show it and the points it earns, or
 * a concept that rules a prospect out. Saved whole with the campaign, as a new
 * revision, so the prospects are scored again.
 */
export function SignalPacksEditor({ initial, onCount }: { initial: readonly AcquisitionSignalPack[]; onCount: (count: number) => void }) {
  const [packs, setPacksState] = useState<PackDraft[]>(() => initial.map(draftOf));
  const setPacks = (next: PackDraft[]) => {
    setPacksState(next);
    onCount(next.length);
  };
  const changePack = (i: number, patch: Partial<PackDraft>) => setPacks(packs.map((p, j) => (j === i ? { ...p, ...patch } : p)));
  const changeConcept = (i: number, k: number, patch: Partial<ConceptDraft>) =>
    changePack(i, { concepts: packs[i]!.concepts.map((c, j) => (j === k ? { ...c, ...patch } : c)) });

  return (
    <div className="space-y-3">
      <input type="hidden" name="signalPacks" value={JSON.stringify(serialise(packs))} />
      {packs.length === 0 ? <p className="text-sm text-muted-foreground">No signal packs yet. Add one: a campaign scores prospects against its packs.</p> : null}
      {packs.map((pack, i) => (
        <details key={i} open={!pack.key} className="rounded-xl border border-border bg-[var(--fx-surface)]">
          <summary className="flex cursor-pointer items-center gap-2 px-4 py-3 text-sm">
            <strong className="font-medium">{pack.label || "New signal pack"}</strong>
            <span className="text-xs text-muted-foreground">
              {FAMILY_LABEL[pack.family]} · {pack.concepts.length} {pack.concepts.length === 1 ? "concept" : "concepts"}
            </span>
          </summary>
          <div className="space-y-3 border-t border-border px-4 py-3">
            <div className="grid gap-3 md:grid-cols-2">
              <Field label="Name">
                <Input value={pack.label} onChange={(e) => changePack(i, { label: e.target.value })} required maxLength={80} />
              </Field>
              <Field label="Family">
                <Select value={pack.family} onChange={(e) => changePack(i, { family: e.target.value as PackDraft["family"] })}>
                  {SIGNAL_PACK_FAMILIES.map((f) => (
                    <option key={f} value={f}>
                      {FAMILY_LABEL[f]}
                    </option>
                  ))}
                </Select>
              </Field>
            </div>
            <Field label="What it looks for">
              <Input value={pack.description} onChange={(e) => changePack(i, { description: e.target.value })} maxLength={300} />
            </Field>
            <label className="flex items-center gap-2 text-xs">
              <input type="checkbox" checked={pack.searchesJobs} onChange={(e) => changePack(i, { searchesJobs: e.target.checked })} className="size-4 accent-primary" />
              The job posts source searches for this pack&apos;s terms
            </label>
            <ol className="space-y-2">
              {pack.concepts.map((concept, k) => (
                <li key={k} className="grid gap-2 rounded-lg border border-border p-3 md:grid-cols-[minmax(0,1fr)_minmax(0,2fr)_6rem_auto]">
                  <Field label="Concept">
                    <Input value={concept.label} onChange={(e) => changeConcept(i, k, { label: e.target.value })} required maxLength={80} />
                  </Field>
                  <Field label="Terms, comma separated">
                    <Textarea rows={2} value={concept.terms} onChange={(e) => changeConcept(i, k, { terms: e.target.value })} required />
                  </Field>
                  <Field label="Points">
                    <Input
                      type="number"
                      min={0}
                      max={100}
                      value={concept.negative ? 0 : concept.maximumPoints}
                      disabled={concept.negative}
                      onChange={(e) => changeConcept(i, k, { maximumPoints: Number(e.target.value) })}
                    />
                  </Field>
                  <div className="flex flex-col justify-end gap-2 pb-1">
                    <label className="flex items-center gap-1.5 text-xs">
                      <input type="checkbox" checked={concept.negative} onChange={(e) => changeConcept(i, k, { negative: e.target.checked })} className="size-4 accent-primary" />
                      Rules out
                    </label>
                    <button
                      type="button"
                      onClick={() => changePack(i, { concepts: pack.concepts.filter((_, j) => j !== k) })}
                      className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
                    >
                      <Trash2 size={13} aria-hidden />
                      Remove concept
                    </button>
                  </div>
                </li>
              ))}
            </ol>
            <div className="flex flex-wrap gap-4">
              <button type="button" onClick={() => changePack(i, { concepts: [...pack.concepts, newConcept()] })} className="inline-flex items-center gap-1 text-xs font-medium text-accent-700 hover:underline">
                <Plus size={14} aria-hidden />
                Add a concept
              </button>
              <button type="button" onClick={() => setPacks(packs.filter((_, j) => j !== i))} className="ml-auto inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground">
                <Trash2 size={13} aria-hidden />
                Remove pack
              </button>
            </div>
          </div>
        </details>
      ))}
      <button
        type="button"
        onClick={() => setPacks([...packs, { label: "", description: "", family: "account_fit", searchesJobs: false, concepts: [newConcept()] }])}
        className="inline-flex items-center gap-1 text-xs font-medium text-accent-700 hover:underline"
      >
        <Plus size={14} aria-hidden />
        Add a signal pack
      </button>
    </div>
  );
}
