"use client";

import { useMemo, useState } from "react";
import { answerOf, refused } from "@/components/shell/answers";
import { RadioCards } from "@/packages/brand/react/Choice";
import { Button } from "@/packages/brand/react/controls";
import { Drawer, DrawerHeader } from "@/packages/brand/react/Dialog";
import { Field } from "@/packages/brand/react/Form";
import { Icon } from "@/packages/brand/react/icons";
import { Textarea } from "@/packages/brand/react/inputs";
import { Alert, Progress } from "@/packages/brand/react/Notice";
import { PreviewFrame } from "@/packages/brand/react/PreviewFrame";
import { toast, toastError } from "@/packages/brand/react/Toaster";
import type { EmailDocument } from "@/lib/design/document";
import { renderDocument } from "@/lib/design/render";
import type { PickItem } from "@/app/(app)/studio/actions";
import { useAttempt } from "./attempt";
import { MaterialPicker, type PickTab } from "./press/MaterialPicker";
import { isMaterial, isQuote, PRESS_ICON, type PressLimits, type PressSource } from "./press/sources";
import { sightAdmin } from "./sighting";
import "./press/press.css";

export interface StudioEmailDraft {
  id: string;
  document: EmailDocument;
  subjects: Array<{ subject: string; preview: string }>;
  notes: string[];
}

export interface StudioEmailProps {
  /** "Email 2 of 3 in Welcome, sent 3 days after email 1, to people who signed up". */
  place: string;
  write: (input: { brief: string; materialIds: string[]; testimonialIds: string[]; attempt: string }) => Promise<{ error?: string; attempt?: string; keepAttempt?: boolean; draft?: StudioEmailDraft }>;
  discard: (draftId: string) => Promise<{ error?: string }>;
  tabs: PickTab[];
  pick: (tab: PickTab, q: string) => Promise<{ items: PickItem[]; unavailable: string[] }>;
  inbox?: string;
}

const LIMITS: PressLimits = { material: 5, growth: 0, quotes: 3 };

/**
 * Undo takes back what Use it puts in the email; the journey's own Save keeps it and marks the draft
 * used.
 */
export function StudioEmailDrawer({ place, write, discard, tabs, pick, inbox, look, onUse }: StudioEmailProps & { look: Parameters<typeof renderDocument>[1]; onUse: (draft: StudioEmailDraft, subject: { subject: string; preview: string } | null) => void }) {
  const [open, setOpen] = useState(false);
  const [brief, setBrief] = useState("");
  const [picked, setPicked] = useState<PressSource[]>([]);
  const [picking, setPicking] = useState(false);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState<StudioEmailDraft | null>(null);
  const [subject, setSubject] = useState("0");
  const { attempt, renew, answered } = useAttempt();
  const preview = useMemo(() => (draft ? renderDocument(draft.document, { ...look, ...(draft.subjects[Number(subject)] ? { subject: draft.subjects[Number(subject)]!.subject } : {}) }).html : ""), [draft, look, subject]);
  const run = async () => {
    setWorking(true);
    setError(null);
    if (picked.some(isMaterial) && inbox) await sightAdmin(inbox);
    // An ask that never got through comes back naming no attempt, so the id is kept and the next press finds the first's.
    const done = await answerOf(write({ brief, materialIds: picked.filter(isMaterial).map((p) => p.id), testimonialIds: picked.filter(isQuote).map((p) => p.id), attempt }));
    setWorking(false);
    answered(done);
    if (done.draft) {
      setDraft(done.draft);
      setSubject("0");
    } else setError(refused(done, "The draft could not be made just now. Try again in a minute."));
  };
  const use = () => {
    if (!draft) return;
    onUse(draft, draft.subjects[Number(subject)] ?? null);
    toast("The draft is on the canvas. Undo takes it back; Save keeps it.", { tone: "success" });
    setDraft(null);
    setOpen(false);
  };
  const throwAway = async () => {
    if (!draft) return;
    const done = await answerOf(discard(draft.id));
    if (done.error) return toastError("Not discarded", done.error);
    setDraft(null);
    toast("Draft discarded.", { tone: "success" });
  };
  return (
    <>
      <Button type="button" size="sm" variant="secondary" onClick={() => setOpen(true)}>
        <Icon name="sparkles" />
        Draft with the studio
      </Button>
      <Drawer open={open} onClose={() => setOpen(false)} size="md">
        <DrawerHeader title="Draft with the studio" subtitle="Kept for you to read first; nothing is sent, and the journey changes only when you save." />
        <div className="growth-stack growth-sheet-body">
          <Alert tone="info" size="sm" title="Where it sits">
            {place}.
          </Alert>
          {draft ? (
            <div className="growth-stack">
              {draft.notes.map((n) => (
                <Alert key={n} tone="info" size="sm">
                  {n}
                </Alert>
              ))}
              {draft.subjects.length ? <RadioCards label="Subject line" name="studio-subject" value={subject} onValueChange={(v) => setSubject(String(v))} options={draft.subjects.map((s, i) => ({ value: String(i), label: s.subject, description: s.preview }))} /> : null}
              <div className="growth-draft-preview">
                <PreviewFrame html={preview} title="The draft as a reader would see it" height={420} />
              </div>
              <div className="growth-actions">
                <Button type="button" variant="primary" onClick={use}>
                  Use it
                </Button>
                <Button type="button" variant="ghost" onClick={() => void throwAway()}>
                  Discard
                </Button>
              </div>
            </div>
          ) : (
            <>
              <Field label="What should it say?" required hint="Facts it needs and you do not give come back as [placeholders].">
                <Textarea value={brief} onValueChange={(v) => { setBrief(v); renew(); }} rows={5} autoGrow maxRows={14} maxLength={4000} showCount />
              </Field>
              <div className="growth-press-from">
                <span className="growth-press-from-label">From</span>
                <ul className="growth-press-chips" aria-label="What it writes from">
                  {picked.map((s) => (
                    <li key={s.id} className="growth-press-chip" data-kind={s.kind}>
                      <span className="growth-press-chip-mark" aria-hidden="true">
                        <Icon name={PRESS_ICON[s.kind]} size={14} />
                      </span>
                      <span className="growth-press-chip-text">
                        <span className="growth-press-chip-title">{s.title}</span>
                        {s.sub ? <span className="growth-press-chip-sub">{s.sub}</span> : null}
                      </span>
                      <Button type="button" size="sm" variant="ghost" className="fx-btn-icon" aria-label={`Remove ${s.title}`} onClick={() => { setPicked((l) => l.filter((x) => x.id !== s.id)); renew(); }}>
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
              {error ? (
                <Alert tone="danger" live="assertive">
                  {error}
                </Alert>
              ) : null}
              {working ? <Progress indeterminate size="sm" label="Drafting the email, about forty seconds" /> : null}
              <div className="growth-actions">
                <Button type="button" variant="primary" onClick={() => void run()} loading={working} disabled={!brief.trim() && !picked.some(isQuote)} leading={<Icon name="sparkles" />}>
                  Draft it
                </Button>
              </div>
              <MaterialPicker open={picking} onClose={() => setPicking(false)} tabs={tabs} picked={picked} limits={LIMITS} pick={pick} onAdd={(s) => { setPicked((l) => (l.some((x) => x.id === s.id) ? l : [...l, s])); renew(); }} />
            </>
          )}
        </div>
      </Drawer>
    </>
  );
}
