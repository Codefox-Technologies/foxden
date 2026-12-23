"use client";

import { useEffect, useState } from "react";
import { RadioGroup } from "@/packages/brand/react/Choice";
import { Button, Select } from "@/packages/brand/react/controls";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/packages/brand/react/Dialog";
import { Field } from "@/packages/brand/react/Form";
import { Icon } from "@/packages/brand/react/icons";
import { Input } from "@/packages/brand/react/inputs";
import { List, ListItem } from "@/packages/brand/react/List";
import { Alert } from "@/packages/brand/react/Notice";
import { ConditionPicker } from "@/components/journeys/ConditionPicker";
import { ASK_KINDS, CONDITION_LIMITS, CONDITION_WORDS, conditionRuleWords, nextConditionId, type BlockShow, type EmailCondition } from "@/lib/design/conditions";
import type { Block, EmailDocument } from "@/lib/design/document";
import type { Condition } from "@/lib/journeys/definition";
import { conditionListsAction, type ConditionLists } from "./actions";

/** Every change is the document's, so Undo takes it back. */

/** Read once per editor while a condition part is open. */
let cached: Promise<ConditionLists> | null = null;
function useLists(): ConditionLists | null {
  const [lists, setLists] = useState<ConditionLists | null>(null);
  useEffect(() => {
    let live = true;
    cached ??= conditionListsAction().catch(() => {
      cached = null;
      return { topics: [], segments: [], tags: [], refs: {} };
    });
    void cached.then((l) => live && setLists(l));
    return () => {
      live = false;
    };
  }, []);
  return lists;
}

const namesFrom = (lists: ConditionLists | null) => ({
  ref: (id: string) => lists?.refs[id] ?? id,
  topic: (id: string | null) => (id ? (lists?.refs[id] ?? "a topic") : "a topic"),
  form: () => "a form",
  segment: (id: string) => lists?.refs[id] ?? "a segment",
  step: () => "an email",
  // A condition names no member or destination (those are journey steps'), but the words take every name.
  member: () => "a member",
  destination: () => "a destination",
  destinationHost: () => null,
  sequence: () => "a sequence",
  zone: "",
});

const conditionsOf = (doc: EmailDocument): EmailCondition[] => (doc.settings.conditions ?? []) as EmailCondition[];
const asPicker = (c: EmailCondition["when"]): Condition => (c.kind === "segment" ? { kind: "segment", segment_id: c.segment_id, frozen: null } : ({ kind: "rules", rules: c.rules } as Condition));
const fromPicker = (c: Condition): EmailCondition["when"] => (c.kind === "segment" ? { kind: "segment", segment_id: c.segment_id } : { kind: "rules", rules: (c as { rules: unknown }).rules });
const FIRST: EmailCondition["when"] = { kind: "rules", rules: { match: "all", rules: [{ field: "tag", op: "has", value: "customer" }] } };

export function ConditionDialog({ open, initial, taken, onClose, onSave }: { open: boolean; initial: EmailCondition | null; taken: readonly string[]; onClose: () => void; onSave: (c: Pick<EmailCondition, "name" | "when">) => void }) {
  const lists = useLists();
  const [name, setName] = useState(initial?.name ?? "");
  const [when, setWhen] = useState<EmailCondition["when"]>(initial?.when ?? FIRST);
  useEffect(() => {
    if (open) {
      setName(initial?.name ?? "");
      setWhen(initial?.when ?? FIRST);
    }
  }, [open, initial]);
  const clash = taken.some((t) => t.toLowerCase() === name.trim().toLowerCase() && t !== initial?.name);
  return (
    <Dialog open={open} onOpenChange={(next) => (next ? null : onClose())}>
      <DialogContent size="md" closeLabel="Close">
        <DialogTitle>{initial ? `Change ${initial.name}` : "New condition"}</DialogTitle>
        <DialogDescription>A name your team reads on the canvas and in results, and who it is: rules, or a segment. {CONDITION_WORDS.decided}</DialogDescription>
        <div className="growth-stack growth-dialog-body">
          <Field label="Name" required hint="Such as Customers, or Trade accounts." error={clash ? `Another condition is called ${name.trim()}.` : undefined}>
            <Input value={name} maxLength={CONDITION_LIMITS.name} onValueChange={setName} />
          </Field>
          {lists ? (
            <ConditionPicker label="Who it is" value={asPicker(when)} onChange={(c) => setWhen(fromPicker(c))} emails={false} lists={{ topics: lists.topics, segments: lists.segments, emails: [], tags: lists.tags }} names={namesFrom(lists)} />
          ) : (
            <p className="growth-muted">Reading your tags, topics and segments…</p>
          )}
        </div>
        <DialogFooter>
          <Button type="button" variant="ghost" size="sm" onClick={onClose}>
            Cancel
          </Button>
          <Button type="button" variant="primary" size="sm" disabled={!name.trim() || clash || !lists} onClick={() => onSave({ name: name.trim(), when })}>
            {initial ? "Save the condition" : "Add the condition"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

type ShowChoice = "everyone" | "matches" | "does_not_match" | "email_only";
const SHOW_CHOICES: Array<{ value: ShowChoice; label: string }> = [
  { value: "everyone", label: "Everyone" },
  { value: "matches", label: "Only people who match" },
  { value: "does_not_match", label: "Everyone except people who match" },
  { value: "email_only", label: "Only in the email, never in the public archive" },
];

/** Any top-level block but an ask. */
export function WhoSeesBlock({ block, doc, onChange }: { block: Block; doc: EmailDocument; onChange: (doc: EmailDocument, key?: string) => void }) {
  const [making, setMaking] = useState(false);
  if (ASK_KINDS.has(block.type)) return <p className="growth-muted">{CONDITION_WORDS.ask}</p>;
  const conditions = conditionsOf(doc);
  const show = block.show;
  const choice: ShowChoice = show ? show.when : "everyone";
  const setShow = (next: BlockShow | undefined) =>
    onChange({ ...doc, blocks: doc.blocks.map((b) => (b.id === block.id ? (next ? { ...b, show: next } : (({ show: _gone, ...rest }) => rest)(b)) : b)) as Block[] });
  const pick = (value: ShowChoice) => {
    if (value === "everyone") return setShow(undefined);
    if (value === "email_only") return setShow({ when: "email_only" });
    const current = show && show.when !== "email_only" ? show.condition : conditions[0]?.id;
    if (!current) return setMaking(true);
    setShow({ when: value, condition: current });
  };
  const add = (made: Pick<EmailCondition, "name" | "when">) => {
    const id = nextConditionId(conditions);
    const when = show && show.when !== "email_only" ? show.when : choice === "does_not_match" ? "does_not_match" : "matches";
    onChange({
      ...doc,
      settings: { ...doc.settings, conditions: [...conditions, { id, ...made }] },
      blocks: doc.blocks.map((b) => (b.id === block.id ? { ...b, show: { when, condition: id } } : b)) as Block[],
    });
    setMaking(false);
  };
  return (
    <div className="growth-stack">
      <RadioGroup label="Who sees this block" value={choice} onValueChange={(v) => pick(v as ShowChoice)} options={SHOW_CHOICES} />
      {show && show.when !== "email_only" ? (
        <Field label="Condition">
          <Select
            value={show.condition}
            onChange={(e) => {
              if (e.currentTarget.value === "__new") setMaking(true);
              else setShow({ when: show.when, condition: e.currentTarget.value });
            }}
          >
            {conditions.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
            {conditions.length < CONDITION_LIMITS.perEmail ? <option value="__new">New condition…</option> : null}
          </Select>
        </Field>
      ) : null}
      <ConditionDialog open={making} initial={null} taken={conditions.map((c) => c.name)} onClose={() => setMaking(false)} onSave={add} />
    </div>
  );
}

export function ConditionsSettings({ doc, onChange }: { doc: EmailDocument; onChange: (doc: EmailDocument, key?: string) => void }) {
  const lists = useLists();
  const conditions = conditionsOf(doc);
  const [editing, setEditing] = useState<EmailCondition | "new" | null>(null);
  const [refused, setRefused] = useState<string | null>(null);
  const usedBy = (id: string) => doc.blocks.filter((b) => b.show && b.show.when !== "email_only" && b.show.condition === id).length;
  const save = (made: Pick<EmailCondition, "name" | "when">) => {
    const next = editing === "new" ? [...conditions, { id: nextConditionId(conditions), ...made }] : conditions.map((c) => (editing && c.id === editing.id ? { ...c, ...made } : c));
    onChange({ ...doc, settings: { ...doc.settings, conditions: next } });
    setEditing(null);
  };
  const remove = (c: EmailCondition) => {
    const n = usedBy(c.id);
    if (n) return setRefused(CONDITION_WORDS.inUse(c.name, n));
    setRefused(null);
    const next = conditions.filter((x) => x.id !== c.id);
    const settings = { ...doc.settings };
    if (next.length) settings.conditions = next;
    else delete settings.conditions;
    onChange({ ...doc, settings });
  };
  return (
    <div className="growth-stack-tight">
      <span className="fx-label">Conditions</span>
      <p className="growth-muted">Show a block only to some readers. {CONDITION_WORDS.decided}</p>
      {conditions.length ? (
        <List label="Conditions">
          {conditions.map((c) => {
            const n = usedBy(c.id);
            return (
              <ListItem
                key={c.id}
                wrap
                title={c.name}
                sub={`${conditionRuleWords(c, { topic: (id) => lists?.refs[id] ?? "a topic", segment: (id) => lists?.refs[id] ?? "a segment" })}. ${n ? `Used by ${n === 1 ? "a block" : `${n} blocks`}.` : "Used by no block."}`}
                trail={
                  <span className="growth-actions">
                    <Button type="button" size="xs" variant="ghost" onClick={() => setEditing(c)}>
                      Change
                    </Button>
                    <Button type="button" size="xs" variant="ghost" onClick={() => remove(c)} aria-label={`Delete ${c.name}`}>
                      <Icon name="trash-2" />
                    </Button>
                  </span>
                }
              />
            );
          })}
        </List>
      ) : null}
      {refused ? (
        <Alert size="sm" tone="warning" onDismiss={() => setRefused(null)}>
          {refused}
        </Alert>
      ) : null}
      {conditions.length < CONDITION_LIMITS.perEmail ? (
        <span>
          <Button type="button" size="sm" onClick={() => setEditing("new")}>
            <Icon name="plus" />
            New condition
          </Button>
        </span>
      ) : null}
      <ConditionDialog open={editing !== null} initial={editing === "new" ? null : editing} taken={conditions.map((c) => c.name)} onClose={() => setEditing(null)} onSave={save} />
    </div>
  );
}
