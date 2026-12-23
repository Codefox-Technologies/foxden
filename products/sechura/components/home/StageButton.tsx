"use client";

import { attempt } from "@/lib/ui/attempt";
import { useEffect, useRef, useState } from "react";
import { isChipColour } from "@/lib/core/fields/colours";
import type { StageOption } from "@/lib/ui/stage-options";
import { Popover, PopoverContent } from "@/packages/brand/react/Popover";
import { toast } from "@/packages/brand/react/Toaster";
import { Picker } from "@/components/ui/Picker";
import { moveStageAction } from "@/app/(work)/actions";

const key = (c: string | null | undefined) => (c && isChipColour(c) ? c : "grey");

/**
 * A refusal puts the old status back and says why. Without `options` (no status field the reader may see) it
 * is a plain fill.
 */
export function StageButton({ recordId, title, stage, options, onChanged }: {
  recordId: string; title: string;
  stage: StageOption | null;
  options?: { field: string; stages: StageOption[] };
  onChanged?: (next: StageOption) => void;
}) {
  const [current, setCurrent] = useState<StageOption | null>(stage);
  const [open, setOpen] = useState(false);
  const [flash, setFlash] = useState(false);
  const ref = useRef<HTMLButtonElement>(null);
  // The page's next read wins over what was picked here: an undo, or someone else's change.
  useEffect(() => setCurrent(stage), [stage]);
  if (!options) return <span className="sx-stage" data-colour={current ? key(current.colour) : undefined} data-empty={current ? undefined : ""}>{current && <span>{current.label}</span>}</span>;

  async function pick(k: string) {
    setOpen(false);
    const next = options!.stages.find((s) => s.key === k);
    if (!next || next.key === current?.key) return;
    const before = current;
    setCurrent(next);
    const res = await attempt(moveStageAction({ recordId, statusField: options!.field, stage: k }));
    if (!res.ok) {
      setCurrent(before);
      return void toast(res.error ?? "The status wasn't changed.", { tone: "danger" });
    }
    setCurrent(next);
    setFlash(true);
    setTimeout(() => setFlash(false), 700);
    onChanged?.(next);
  }

  return (
    <>
      <button ref={ref} type="button" className="sx-stage" data-colour={current ? key(current.colour) : undefined} data-empty={current ? undefined : ""} data-flash={flash || undefined}
        aria-haspopup="listbox" aria-expanded={open} aria-label={`Status of ${title}: ${current?.label ?? "not set"}`} onClick={() => setOpen((o) => !o)}>
        {current && <span>{current.label}</span>}
      </button>
      {open && (
        <Popover open onOpenChange={setOpen} anchorRef={ref}>
          <PopoverContent className="sx-float" aria-label={`Status of ${title}`}>
            <Picker label={`Status of ${title}`} layout="grid" options={options.stages.map((s) => ({ id: s.key, label: s.label, colour: s.colour }))}
              value={current ? [current.key] : []} onCommit={(v) => (typeof v === "string" ? void pick(v) : setOpen(false))} onCancel={() => setOpen(false)} />
          </PopoverContent>
        </Popover>
      )}
    </>
  );
}
