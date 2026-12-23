"use client";

import { useState } from "react";
import { VISIBILITY_COPY, VISIBILITY_ORDER, type Visibility } from "@codefox/shared/access";
import { ActionForm, SubmitButton } from "@/packages/brand/react/ActionForm";
import { toastNotice, toastRefusal } from "@/components/settings/saved";
import { Checkbox } from "@/packages/brand/react/Choice";
import { guardSubmit, useConfirm } from "@/packages/brand/react/Dialog";
import { Field, Input, Select } from "@/packages/brand/react/controls";
import { defineSpaceTypeAction, deleteSpaceTypeAction } from "@/app/(app)/spaces/actions";
import type { SpaceMark as Mark } from "@/lib/spaces/look";
import { LookFields } from "@/components/spaces/LookFields";
import { lookProblem, type LookDraft } from "@/components/spaces/look-picker";

/**
 * The server checks it all again (`defineSpaceType`), keeps what this form does not show, and refuses a
 * changed link while any of its spaces is linked.
 */

export interface SpaceTypeValues {
  key: string | null;
  singular: string;
  plural: string;
  look: "face" | "icon" | "emoji";
  icon: string | null;
  emoji: string | null;
  link: string;
  holdsRooms: boolean;
  outsideSharing: boolean;
  forOneParty: boolean;
  defaultVisibility: Visibility;
  agents: "read" | "suggest" | "write";
  startingTemplateId: string;
}

const AGENT_CHOICES = [
  { value: "write", label: "Save at once" },
  { value: "suggest", label: "Suggest, for someone to accept" },
  { value: "read", label: "Only read" },
] as const;

export function SpaceTypeForm({ values, links, faceMark, templates }: {
  values: SpaceTypeValues;
  links: ReadonlyArray<{ value: string; label: string }>;
  faceMark: Mark;
  templates: ReadonlyArray<{ id: string; title: string; spaceName: string }>;
}) {
  const [draft, setDraft] = useState<LookDraft>({ look: values.look, icon: values.icon ?? "shelf", emoji: values.emoji ?? "" });
  const [tried, setTried] = useState(false);
  const [plural, setPlural] = useState(values.plural);
  return (
    <ActionForm
      action={defineSpaceTypeAction}
      onError={toastRefusal("Could not save the type.")}
      className="lib-stack lib-type-form"
      onSubmit={(e) => {
        setTried(true);
        if (lookProblem(draft)) e.preventDefault();
      }}
      onSuccess={(state) => (setTried(false), toastNotice(state))}
      renderMessage={() => null}
    >
      {values.key && <input type="hidden" name="key" value={values.key} />}
      <div className="lib-type-pair">
        <Field label="One space" hint="Client, Matter, Property.">
          <Input name="singular" required maxLength={40} defaultValue={values.singular} autoComplete="off" />
        </Field>
        <Field label="Several" hint="The sidebar's heading.">
          <Input name="plural" required maxLength={40} value={plural} onChange={(e) => setPlural(e.target.value)} autoComplete="off" />
        </Field>
      </div>
      <LookFields choices={["face", "icon", "emoji"]} draft={draft} onChange={setDraft} preview={{ name: plural.trim() || "Your spaces", slug: "", fallback: faceMark }} showProblem={tried} />
      <div className="lib-type-pair">
        <Field label="Each stands for" hint="One space for each record of that kind.">
          <Select name="link" defaultValue={values.link} search={false}>
            <option value="">Nothing in another app</option>
            {links.map((l) => (
              <option key={l.value} value={l.value}>{l.label}</option>
            ))}
          </Select>
        </Field>
        <Field label="A new one starts with" hint="A template whose pages it gets.">
          <Select name="startingTemplateId" defaultValue={values.startingTemplateId} search={templates.length > 8}>
            <option value="">An empty space</option>
            {/* One set by a manager who can open it, in a space this one cannot: kept as it is, never named. */}
            {values.startingTemplateId && !templates.some((t) => t.id === values.startingTemplateId) && <option value={values.startingTemplateId}>A template you cannot open</option>}
            {templates.map((t) => (
              <option key={t.id} value={t.id}>{`${t.title} (${t.spaceName})`}</option>
            ))}
          </Select>
        </Field>
        <Field label="Who can open a new one">
          <Select name="defaultVisibility" defaultValue={values.defaultVisibility} search={false}>
            {VISIBILITY_ORDER.map((v) => (
              <option key={v} value={v}>{VISIBILITY_COPY[v].label}</option>
            ))}
          </Select>
        </Field>
        <Field label="What AI may do" hint="Never more than whoever it works for may.">
          <Select name="agents" defaultValue={values.agents} search={false}>
            {AGENT_CHOICES.map((c) => (
              <option key={c.value} value={c.value}>{c.label}</option>
            ))}
          </Select>
        </Field>
      </div>
      <div className="lib-stack">
        <Checkbox name="forOneParty" defaultChecked={values.forOneParty} label="Each is for one client or company" description="A room greets its visitors with the space's name." />
        <Checkbox name="holdsRooms" defaultChecked={values.holdsRooms} label="Rooms" description="Its pages can be shown in a room to named people outside." />
        <Checkbox name="outsideSharing" defaultChecked={values.outsideSharing} label="Sharing outside" description="Its editors may share a page outside the company, where the space allows it." />
      </div>
      <div>
        <SubmitButton className="fx-btn fx-btn-primary" pendingLabel={values.key ? "Saving…" : "Adding…"}>{values.key ? "Save" : "Add the type"}</SubmitButton>
      </div>
    </ActionForm>
  );
}

/** While it holds spaces, they move to another type first, and the confirm says how many and where. */
export function DeleteSpaceType({ typeKey, plural, held, linked, linkWords, others }: {
  typeKey: string;
  plural: string;
  held: number;
  linked: number;
  linkWords: string | null;
  others: ReadonlyArray<{ key: string; plural: string; sameLink: boolean }>;
}) {
  const confirm = useConfirm();
  const [moveTo, setMoveTo] = useState(others[0]?.key ?? "");
  const target = others.find((o) => o.key === moveTo);
  if (held && !others.length) return <p className="fx-hint">It holds {held === 1 ? "a space" : `${held} spaces`}, and there is no other type to move {held === 1 ? "it" : "them"} to. Add one first.</p>;
  return (
    <ActionForm action={deleteSpaceTypeAction} onError={toastRefusal("Could not delete the type.")} className="lib-stack lib-setting-body">
      <input type="hidden" name="key" value={typeKey} />
      {held > 0 && (
        <Field label={`Move its ${held === 1 ? "space" : `${held} spaces`} to`} hint={linked ? `A space keeps its link to its ${linkWords ?? "record"} only in a type linked to the same kind of record; elsewhere the link ends.` : "Each moves with its pages, its members and its rooms."}>
          <Select name="moveTo" value={moveTo} onChange={(e) => setMoveTo(e.target.value)} search={false}>
            {others.map((o) => (
              <option key={o.key} value={o.key}>{o.plural}</option>
            ))}
          </Select>
        </Field>
      )}
      <div>
        <button
          type="submit"
          className="fx-btn fx-btn-danger"
          onClick={guardSubmit(confirm, {
            title: `Delete ${plural}?`,
            message: held
              ? `Its ${held === 1 ? "space moves" : `${held} spaces move`} to ${target?.plural ?? "the type you chose"} first, with their pages.${linked && !target?.sameLink ? ` ${linked === 1 ? "Its link" : `The ${linked} links`} to ${linkWords ? `a ${linkWords}` : "a record"} end${linked === 1 ? "s" : ""}.` : ""} The type, its names and its look go for good.`
              : "It holds no spaces. The type, its names and its look go for good.",
            confirmLabel: held ? "Move and delete" : "Delete",
          })}
        >
          {held ? `Move ${held === 1 ? "it" : "them"} and delete ${plural}` : `Delete ${plural}`}
        </button>
      </div>
    </ActionForm>
  );
}
