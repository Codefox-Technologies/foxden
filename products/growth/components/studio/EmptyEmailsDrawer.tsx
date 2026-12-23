"use client";

import { useEffect, useRef, useState } from "react";
import NextLink from "next/link";
import { useRouter } from "next/navigation";
import { PressButton, answerOf } from "@/components/shell/answers";
import { Button, buttonClass } from "@/packages/brand/react/controls";
import { Drawer, DrawerHeader } from "@/packages/brand/react/Dialog";
import { Field } from "@/packages/brand/react/Form";
import { Icon } from "@/packages/brand/react/icons";
import { Textarea } from "@/packages/brand/react/inputs";
import { Alert, Progress } from "@/packages/brand/react/Notice";
import type { PickItem } from "@/app/(app)/studio/actions";
import { MaterialPicker, type PickTab } from "./press/MaterialPicker";
import { isMaterial, PRESS_ICON, type PressLimits, type PressSource } from "./press/sources";
import { askItem, toDraft } from "./batch-ask";
import { ItemAttempts } from "./item-attempts";
import { sightAdmin } from "./sighting";
import type { StudioEmailDraft } from "./StudioEmailDrawer";
import "./press/press.css";

export interface EmptyEmailsProps {
  journeyId: string;
  /** In path order, each with its place in words. */
  emails: Array<{ stepId: string; label: string; line: string }>;
  write: (journeyId: string, stepId: string, input: { brief: string; materialIds?: string[]; attempt?: string }) => Promise<{ error?: string; keepAttempt?: boolean; draft?: StudioEmailDraft }>;
  use: (draftId: string, revision: number) => Promise<{ error?: string; revision?: number }>;
  tabs: PickTab[];
  pick: (tab: PickTab, q: string) => Promise<{ items: PickItem[]; unavailable: string[] }>;
  inbox?: string;
  /** The path editor has changes not saved: Use it would lose them, so it waits. */
  dirty: boolean;
  /** As the editor holds it. */
  revision: number;
}

const LIMITS: PressLimits = { material: 5, growth: 0, quotes: 0 };
type Row = { stepId: string; state: "waiting" | "drafting" | "ready" | "used" | "failed"; draft?: StudioEmailDraft; error?: string };

/**
 * Use it carries the revision the drawer opened with, then its own: a journey changed elsewhere refuses
 * and loses nothing.
 */
export function EmptyEmailsDrawer({ journeyId, emails, write, use, tabs, pick, inbox, dirty, revision }: EmptyEmailsProps) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [brief, setBrief] = useState("");
  const [picked, setPicked] = useState<PressSource[]>([]);
  const [picking, setPicking] = useState(false);
  const [rows, setRows] = useState<Row[]>([]);
  const [at, setAt] = useState(revision);
  const [usedAny, setUsedAny] = useState(false);
  // One request id per email: a press again asks only for the emails with no draft, and a dropped answer
  // is found again; a change to the brief or the material makes every next ask new.
  const attempts = useRef(new ItemAttempts());
  useEffect(() => attempts.current.renewAll(), [brief, picked]);
  const running = rows.some((r) => r.state === "drafting" || r.state === "waiting");
  if (!emails.length) return null;
  const set = (stepId: string, patch: Partial<Row>) => setRows((list) => list.map((r) => (r.stepId === stepId ? { ...r, ...patch } : r)));
  const run = async () => {
    // One ready or used is left as it is.
    const rowOf = (stepId: string) => rows.find((r) => r.stepId === stepId);
    const todo = toDraft(emails, (e) => rowOf(e.stepId)?.state);
    setRows(emails.map((e) => (todo.includes(e) ? { stepId: e.stepId, state: "waiting" } : rowOf(e.stepId)!)));
    if (!rows.some((r) => r.state === "used")) setAt(revision);
    if (picked.some(isMaterial) && inbox) await sightAdmin(inbox);
    // One after another: each a draft of its own, counted and billed as one, within the gateway's own time.
    for (const e of todo) {
      set(e.stepId, { state: "drafting" });
      const done = await askItem(attempts.current, e.stepId, (attempt) => write(journeyId, e.stepId, { brief, materialIds: picked.map((p) => p.id), attempt }));
      if ("thrown" in done) set(e.stepId, { state: "failed", error: "It could not be drafted just now. Try again in a minute." });
      else set(e.stepId, done.draft ? { state: "ready", draft: done.draft } : { state: "failed", error: done.error ?? "It could not be drafted just now." });
    }
  };
  const useOne = async (row: Row) => {
    if (!row.draft) return;
    const done = await answerOf(use(row.draft.id, at));
    if (done.error) return set(row.stepId, { error: done.error });
    if (done.revision !== undefined) setAt(done.revision);
    setUsedAny(true);
    set(row.stepId, { state: "used", error: undefined });
  };
  const close = () => {
    setOpen(false);
    // The journey changed under the editor: it opens again on the new draft.
    if (usedAny) router.refresh();
  };
  return (
    <>
      <Alert
        tone="info"
        title={emails.length === 1 ? "1 email has nothing in it" : `${emails.length} emails have nothing in them`}
        action={
          <Button type="button" size="sm" onClick={() => setOpen(true)}>
            <Icon name="sparkles" /> Draft the empty emails
          </Button>
        }
      >
        {emails.map((e) => e.label).join(", ")}.
      </Alert>
      <Drawer open={open} onClose={close} size="md">
        <DrawerHeader title="Draft the empty emails" subtitle="Each kept for you to read first; the journey changes only when you use one." />
        <div className="growth-stack growth-sheet-body">
          <Field label="What should they say?" required hint="One brief for all of them; each knows where it sits and reads the email before it.">
            <Textarea value={brief} onValueChange={setBrief} rows={4} autoGrow maxRows={12} maxLength={4000} showCount disabled={running} />
          </Field>
          {tabs.length ? (
            <div className="growth-press-from">
              <span className="growth-press-from-label">From</span>
              <ul className="growth-press-chips" aria-label="What they write from">
                {picked.map((s) => (
                  <li key={s.id} className="growth-press-chip" data-kind={s.kind}>
                    <span className="growth-press-chip-mark" aria-hidden="true">
                      <Icon name={PRESS_ICON[s.kind]} size={14} />
                    </span>
                    <span className="growth-press-chip-text">
                      <span className="growth-press-chip-title">{s.title}</span>
                    </span>
                    <Button type="button" size="sm" variant="ghost" className="fx-btn-icon" aria-label={`Remove ${s.title}`} onClick={() => setPicked((l) => l.filter((x) => x.id !== s.id))}>
                      <Icon name="x" size={14} />
                    </Button>
                  </li>
                ))}
                <li>
                  <Button type="button" size="sm" variant="ghost" onClick={() => setPicking(true)}>
                    <Icon name="plus" size={14} /> Add
                  </Button>
                </li>
              </ul>
            </div>
          ) : null}
          <div className="growth-actions">
            <Button type="button" variant="primary" onClick={() => void run()} loading={running} disabled={!brief.trim() || (rows.length > 0 && rows.every((r) => r.state === "ready" || r.state === "used"))} leading={<Icon name="sparkles" />}>
              {rows.length ? "Draft the rest" : `Draft ${emails.length === 1 ? "it" : `all ${emails.length}`}`}
            </Button>
          </div>
          {running ? <Progress indeterminate size="sm" label={`Drafting each email in turn, about forty seconds each`} /> : null}
          {dirty && rows.some((r) => r.state === "ready") ? (
            <Alert tone="warning" size="sm">
              Save the journey first: using a draft now would lose the changes you have not saved.
            </Alert>
          ) : null}
          {rows.length ? (
            <ul className="growth-finding-list" aria-label="The emails">
              {rows.map((r) => {
                const e = emails.find((x) => x.stepId === r.stepId)!;
                return (
                  <li key={r.stepId} className="growth-press-idea">
                    <span className="growth-press-idea-words">
                      <span className="growth-press-idea-label">{e.line}</span>
                      <span>
                        {r.state === "waiting"
                          ? "Waiting its turn"
                          : r.state === "drafting"
                            ? "Drafting…"
                            : r.state === "used"
                              ? "In the journey's draft."
                              : r.draft
                                ? r.draft.subjects[0]?.subject ?? "Drafted"
                                : r.error}
                      </span>
                      {r.error && r.draft ? <span className="growth-press-line">{r.error}</span> : null}
                    </span>
                    {r.state === "ready" && r.draft ? (
                      <span className="growth-actions">
                        <NextLink className={buttonClass({ variant: "ghost", size: "sm" })} href={`/studio/drafts/${r.draft.id}`}>
                          Read it
                        </NextLink>
                        <PressButton type="button" size="sm" disabled={dirty} onPress={() => useOne(r)}>
                          Use it
                        </PressButton>
                      </span>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          ) : null}
          {tabs.length ? <MaterialPicker open={picking} onClose={() => setPicking(false)} tabs={tabs} picked={picked} limits={LIMITS} pick={pick} onAdd={(s) => setPicked((l) => (l.some((x) => x.id === s.id) ? l : [...l, s]))} /> : null}
        </div>
      </Drawer>
    </>
  );
}
