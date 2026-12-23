"use client";

import NextLink from "next/link";
import { useState } from "react";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { answerOf, useHeld } from "@/components/shell/answers";
import { CheckboxGroup } from "@/packages/brand/react/Choice";
import { CopyRow } from "@/packages/brand/react/Frame";
import { Button } from "@/packages/brand/react/controls";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle, useConfirm } from "@/packages/brand/react/Dialog";
import { EmptyState } from "@/packages/brand/react/feedback";
import { Segmented } from "@/packages/brand/react/Filter";
import { Field } from "@/packages/brand/react/Form";
import { Icon } from "@/packages/brand/react/icons";
import { Input } from "@/packages/brand/react/inputs";
import { Link } from "@/packages/brand/react/Link";
import { toast, toastError } from "@/packages/brand/react/Toaster";
import type { SiteInput } from "@/lib/sites/sites";
import type { SiteWall } from "@/lib/sites/walls";

export interface WallQuote {
  id: string;
  name: string;
  words: string;
}

const LIMITS = { walls: 5, name: 80, heading: 120, testimonials: 12 } as const;
const short = (w: string) => (w.length > 90 ? `${w.slice(0, 87)}...` : w);

/**
 * Up to five walls, saved as the site's whole list through the site's own save, so a tool's change waits
 * on a live site as its forms do.
 */
export function SiteWalls({ walls, quotes, placeholders, save, readOnly }: { walls: SiteWall[]; quotes: WallQuote[]; placeholders: Record<string, string>; save: (input: SiteInput) => Promise<ActionState>; readOnly: boolean }) {
  const [editing, setEditing] = useState<{ index: number | null; draft: Omit<SiteWall, "key"> & { key?: string } } | null>(null);
  const [busy, setBusy] = useState(false);
  const held = useHeld(busy);
  const confirm = useConfirm();
  const byId = new Map(quotes.map((q) => [q.id, q]));
  // A customer may choose to be quoted with no name: that one is still shown, as words alone.
  const nameOf = (id: string) => (byId.has(id) ? byId.get(id)!.name || "No name, words alone" : "One that can no longer be shown");

  async function saveAll(next: Array<Omit<SiteWall, "key"> & { key?: string }>, done: string): Promise<boolean> {
    setBusy(true);
    try {
      const res = await answerOf(save({ walls: next }));
      if (res.error) {
        toastError("Not saved", res.error);
        return false;
      }
      toast(res.notice === "Saved." ? done : (res.notice ?? done), { tone: "success" });
      return true;
    } finally {
      setBusy(false);
    }
  }

  const draft = editing?.draft;
  const set = (patch: Partial<Omit<SiteWall, "key">>) => setEditing((e) => (e ? { ...e, draft: { ...e.draft, ...patch } } : e));

  return (
    <div className="growth-stack">
      {walls.length === 0 ? (
        <EmptyState
          headingLevel={3}
          title="No testimonial walls yet"
          hint="A wall shows customers' agreed words on your website, where its placeholder is."
          action={readOnly ? undefined : <Button onClick={() => setEditing({ index: null, draft: { name: "", heading: "What customers say", testimonialIds: [], layout: "grid" } })}>Add a wall</Button>}
        />
      ) : (
        <ul className="growth-site-walls" aria-label="Testimonial walls">
          {walls.map((w, i) => (
            <li key={w.key} className="growth-stack-tight">
              <div className="growth-site-wall-head">
                <h3>{w.name}</h3>
                {readOnly ? null : (
                  <span className="growth-actions">
                    <Button size="sm" variant="ghost" onClick={() => setEditing({ index: i, draft: { ...w } })}>
                      Edit
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      {...held(w.key, () =>
                        void confirm({ title: `Remove ${w.name}?`, message: "Your website stops drawing it where its placeholder is. The testimonials stay.", confirmLabel: "Remove", tone: "danger" }).then((ok) => {
                          if (ok) void saveAll(walls.filter((_, j) => j !== i), "Removed.");
                        })
                      )}
                    >
                      Remove
                    </Button>
                  </span>
                )}
              </div>
              <p className="growth-muted">
                {w.testimonialIds.length
                  ? `${w.testimonialIds.length} ${w.testimonialIds.length === 1 ? "testimonial" : "testimonials"} as a ${w.layout === "list" ? "list" : "grid"}, ${w.heading ? `under “${w.heading}”` : "with no heading"}.`
                  : "No testimonials chosen yet: it draws nothing."}
              </p>
              {w.testimonialIds.length ? (
                <ul className="growth-site-wall-quotes" aria-label={`In ${w.name}`}>
                  {w.testimonialIds.slice(0, 3).map((id) => {
                    const q = byId.get(id);
                    return (
                      <li key={id}>
                        {q ? <><q>{short(q.words)}</q> <span className="growth-muted">{q.name || "No name given"}</span></> : <span className="growth-muted">{nameOf(id)}</span>}
                      </li>
                    );
                  })}
                  {w.testimonialIds.length > 3 ? <li className="growth-muted">and {w.testimonialIds.length - 3} more</li> : null}
                </ul>
              ) : null}
              <CopyRow label={`Where ${w.name} appears`} value={placeholders[w.key] ?? ""} />
            </li>
          ))}
        </ul>
      )}
      {readOnly || walls.length === 0 ? null : (
        <div className="growth-actions">
          <Button disabled={walls.length >= LIMITS.walls} onClick={() => setEditing({ index: null, draft: { name: "", heading: "What customers say", testimonialIds: [], layout: "grid" } })}>
            <Icon name="plus" /> Add a wall
          </Button>
          {walls.length >= LIMITS.walls ? <span className="growth-muted">A site has at most {LIMITS.walls} walls.</span> : null}
        </div>
      )}
      <Dialog open={editing !== null} onOpenChange={(open) => (open ? null : setEditing(null))}>
        <DialogContent size="md" closeLabel="Close">
          <DialogTitle>{editing?.index === null ? "Add a wall" : `Edit ${walls[editing?.index ?? 0]?.name ?? "the wall"}`}</DialogTitle>
          <DialogDescription>Only words customers agreed to share. One they withdraw leaves your website on the next page view.</DialogDescription>
          {draft ? (
            <div className="growth-stack">
              <Field label="Name" hint="What the team calls it. Visitors never see it.">
                <Input value={draft.name} maxLength={LIMITS.name} onValueChange={(v) => set({ name: v })} />
              </Field>
              <Field label="Heading" optional>
                <Input value={draft.heading} maxLength={LIMITS.heading} onValueChange={(v) => set({ heading: v })} />
              </Field>
              {quotes.length === 0 ? (
                <EmptyState
                  headingLevel={3}
                  title="No agreed testimonials yet"
                  hint="A wall shows only words customers agreed to share."
                  action={
                    <Link asChild>
                      <NextLink href="/reviews#testimonials">Reviews, Testimonials</NextLink>
                    </Link>
                  }
                />
              ) : (
                <CheckboxGroup
                  legend="Which testimonials"
                  hint={`${draft.testimonialIds.length} of ${LIMITS.testimonials} chosen, shown in the order chosen.`}
                  value={draft.testimonialIds}
                  onValueChange={(next) => set({ testimonialIds: [...draft.testimonialIds.filter((id) => next.includes(id)), ...next.filter((id) => !draft.testimonialIds.includes(id))].slice(0, LIMITS.testimonials) })}
                  options={quotes.map((q) => ({ value: q.id, label: q.name || "No name, words alone", description: short(q.words), disabled: !draft.testimonialIds.includes(q.id) && draft.testimonialIds.length >= LIMITS.testimonials }))}
                />
              )}
              <Field label="Layout">
                <Segmented label="Layout" size="sm" value={draft.layout} onValueChange={(v) => set({ layout: v === "list" ? "list" : "grid" })} options={[{ value: "grid", label: "Grid" }, { value: "list", label: "List" }]} />
              </Field>
            </div>
          ) : null}
          <DialogFooter>
            <Button variant="ghost" onClick={() => setEditing(null)}>
              Cancel
            </Button>
            <Button
              variant="primary"
              loading={busy}
              loadingLabel="Saving…"
              onClick={async () => {
                if (!editing) return;
                const next = editing.index === null ? [...walls, editing.draft] : walls.map((w, j) => (j === editing.index ? { ...editing.draft, key: w.key } : w));
                if (await saveAll(next, editing.index === null ? "Wall added." : "Saved.")) setEditing(null);
              }}
            >
              Save the wall
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
