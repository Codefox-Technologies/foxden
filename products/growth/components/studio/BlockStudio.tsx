"use client";

import { useState } from "react";
import { answerOf, refused } from "@/components/shell/answers";
import { Button } from "@/packages/brand/react/controls";
import { Field } from "@/packages/brand/react/Form";
import { Icon } from "@/packages/brand/react/icons";
import { Textarea } from "@/packages/brand/react/inputs";
import { Alert, Progress } from "@/packages/brand/react/Notice";
import { Proposal } from "@/packages/brand/react/Proposal";
import { plainWords, type PageBlock } from "@/lib/pages/document";
import type { PickItem } from "@/app/(app)/studio/actions";
import { PracticeAiLine } from "@/components/ai/PracticeAiInEditors";
import { useAttempt } from "./attempt";
import { MaterialPicker, type PickTab } from "./press/MaterialPicker";
import { BLOCK_LIMITS, PRESS_ICON, type PressSource } from "./press/sources";
import { sightAdmin } from "./sighting";
import "./press/press.css";

export const BLOCK_ROLE: Partial<Record<PageBlock["type"], string>> = {
  hero: "The top of the page: what it is for, one line, one action",
  heading: "A heading for the part that follows",
  text: "A paragraph or a short list: what a visitor should know here",
  columns: "Two or three short points side by side",
  button: "The words on the button: what pressing it does",
};

const textIn = (n: unknown): string => {
  if (!n || typeof n !== "object") return "";
  const node = n as { text?: unknown; content?: unknown };
  if (typeof node.text === "string") return node.text;
  return Array.isArray(node.content) ? node.content.map(textIn).join("") : "";
};
/** Each list item is a line of its own. */
const linesIn = (doc: unknown): string[] => {
  const top = (doc as { content?: unknown[] })?.content ?? [];
  return top.flatMap((n) => ((n as { type?: string }).type === "paragraph" ? [textIn(n)] : ((n as { content?: unknown[] }).content ?? []).map((item) => textIn(item)))).filter(Boolean);
};

export function blockWords(b: PageBlock): string[] {
  if (b.type === "hero") return [b.heading, b.text, b.button.label ? `Button: ${b.button.label}` : ""].filter(Boolean);
  if (b.type === "heading") return [plainWords(b.content)];
  if (b.type === "text") return linesIn(b.content);
  if (b.type === "button") return [b.label];
  if (b.type === "columns") return b.columns.flatMap((c) => c.blocks.flatMap((k) => (k.type === "heading" ? [plainWords(k.content)] : k.type === "text" ? linesIn(k.content) : k.type === "button" ? [`Button: ${k.label}`] : [])));
  return [];
}

export interface BlockProposalView {
  draftId: string;
  blockId: string;
  block: PageBlock;
  notes: string[];
  explanation: string;
}

export interface BlockStudioProps {
  block: PageBlock;
  proposal: BlockProposalView | null;
  write: (input: { brief: string; materialIds: string[]; attempt: string }) => Promise<{ error?: string; attempt?: string; keepAttempt?: boolean; proposal?: BlockProposalView }>;
  onProposal: (p: BlockProposalView) => void;
  onUse: () => void;
  onKeep: () => void;
  busy?: boolean;
  tabs: PickTab[];
  pick: (tab: PickTab, q: string) => Promise<{ items: PickItem[]; unavailable: string[] }>;
  inbox?: string;
}

/** Use it puts only the words into the block, and Save keeps them; Keep mine discards the draft. */
export function BlockStudio({ block, proposal, write, onProposal, onUse, onKeep, busy = false, tabs, pick, inbox }: BlockStudioProps) {
  const [brief, setBrief] = useState("");
  const [picked, setPicked] = useState<PressSource[]>([]);
  const [picking, setPicking] = useState(false);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { attempt, renew, answered } = useAttempt();
  if (proposal) {
    return (
      <section className="growth-ins-sec growth-stack-tight" aria-label="From the studio">
        <Proposal label="Written by the model" onUse={onUse} onKeep={onKeep} busy={busy}>
          <div className="growth-stack-tight">
            {blockWords(proposal.block).map((line, i) => (
              <span key={i}>{line}</span>
            ))}
          </div>
        </Proposal>
        <PracticeAiLine />
        {proposal.notes.map((n) => (
          <Alert key={n} tone="info" size="sm">
            {n}
          </Alert>
        ))}
      </section>
    );
  }
  const run = async () => {
    setWorking(true);
    setError(null);
    // Foxden Admin sees the person first when material is read, as every press does.
    if (picked.length && inbox) await sightAdmin(inbox);
    // An ask that never got through comes back naming no attempt, so the id is kept and the next press finds the first's.
    const done = await answerOf(write({ brief, materialIds: picked.map((p) => p.id), attempt }));
    setWorking(false);
    answered(done);
    if (done.proposal) onProposal(done.proposal);
    else setError(refused(done, "The block could not be written just now. Try again in a minute."));
  };
  return (
    <section className="growth-ins-sec growth-stack-tight" aria-labelledby={`studio-${block.id}`}>
      <span id={`studio-${block.id}`} className="growth-ins-label">
        Write with the studio
      </span>
      <Field label="What should this block say?">
        <Textarea
          value={brief}
          onValueChange={(v) => {
            setBrief(v);
            renew();
          }}
          rows={3}
          autoGrow
          maxLength={500}
          showCount
          placeholder={BLOCK_ROLE[block.type]}
        />
      </Field>
      {tabs.length ? (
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
      ) : null}
      {error ? (
        <Alert tone="danger" size="sm" live="assertive">
          {error}
        </Alert>
      ) : null}
      {working ? <Progress indeterminate size="sm" label="Writing the block, about twenty seconds" /> : null}
      <div>
        <Button type="button" size="sm" onClick={() => void run()} loading={working} disabled={!brief.trim()} leading={<Icon name="sparkles" />}>
          Write it
        </Button>
      </div>
      {tabs.length ? <MaterialPicker open={picking} onClose={() => setPicking(false)} tabs={tabs} picked={picked} limits={BLOCK_LIMITS} pick={pick} onAdd={(s) => { setPicked((l) => (l.some((x) => x.id === s.id) ? l : [...l, s])); renew(); }} /> : null}
    </section>
  );
}
