"use client";

import Link from "next/link";
import { useState } from "react";
import { VISIBILITY_COPY, VISIBILITY_ORDER, type Visibility } from "@codefox/shared/access";
import { ActionForm } from "@/packages/brand/react/ActionForm";
import { toastNotice, toastRefusal } from "@/components/settings/saved";
import { refusalOnly, SaveBar, useUnsaved } from "@/components/settings/SaveBar";
import { TabPanel, Tabs } from "@/packages/brand/react/Tabs";
import { guardSubmit, useConfirm } from "@/packages/brand/react/Dialog";
import { buttonClass, Field, Input, Select } from "@/packages/brand/react/controls";
import { FormSection } from "@/packages/brand/react/FormLayout";
import { defineSpaceTypeAction, deleteSpaceTypeAction } from "@/app/(app)/spaces/actions";
import type { SpaceMark as Mark } from "@/lib/spaces/look";
import { LegendSwatch } from "@/components/graph/look";
import { SLOT_NAMES } from "@/components/graph/palette";
import { WHO_CAN_OPEN } from "@/components/spaces/access-words";
import { LookFields } from "@/components/spaces/LookFields";
import { lookProblem, type LookDraft } from "@/components/spaces/look-picker";
import { inSentence } from "@/components/shell/rail-sections";

/**
 * A space type's editor, a manager's (0043, Settings, Space types), as one form in four parts (the suite's `Tabs`,
 * in place): its names and look; how the sidebar and its list show it; what its spaces are and who can open a new
 * one; and what AI may do in them (0049). Every part stays in the form while another is shown, so every field is
 * posted and what is unticked is off; a field the browser refuses brings its part forward. Its place among the types
 * is not here: the list is put in order by moving its rows. The server checks it all again (`defineSpaceType`), and
 * refuses a changed link while any of its spaces is linked.
 */

export interface TypeEditorValues {
  key: string | null;
  singular: string;
  plural: string;
  railCap: number | null;
  goLetters: boolean;
  look: "face" | "icon" | "emoji";
  icon: string | null;
  emoji: string | null;
  /** `app:recordType`, or "". */
  link: string;
  holdsRooms: boolean;
  outsideSharing: boolean;
  forOneParty: boolean;
  defaultVisibility: Visibility;
  graphSlot: number;
  columns: string[];
  agents: "read" | "suggest" | "write";
  /** The organisation template a new space starts from (0062), or "" for none. */
  startingTemplateId: string;
  /** Days a page may go unchanged and unreviewed before lint calls it stale (0062). */
  staleAfterDays: number;
  /** The organisation template its spaces follow as their instructions for agents (0077), or "" for none. */
  instructionsTemplateId: string;
  /** What an AI's save does with known pages it names without a link (0079). */
  linkMentions: "off" | "suggest" | "on";
}

/** What AI may do in a type's spaces (0049), in the order the editor offers it: the most first. */
const AGENT_CHOICES = [
  { value: "write", label: "Save at once", hint: "Each edit is marked as written by AI, and everything one session wrote can be undone in one action." },
  { value: "suggest", label: "Suggest", hint: "An AI's edit, or a new page, waits for someone to accept it." },
  { value: "read", label: "Only read", hint: "AI reads its pages and never changes or suggests anything." },
] as const;

/** What an AI's save does with known pages it names without a link (0079), the most first. */
const MENTION_CHOICES = [
  { value: "on", label: "Link them", hint: "Each mention becomes a link in the same save." },
  { value: "suggest", label: "Tell the AI", hint: "The AI is told which pages it named, and links them if it chooses." },
  { value: "off", label: "Do nothing", hint: "Mentions stay as plain text." },
] as const;

const PARTS = [
  { value: "names", label: "Names and look" },
  { value: "lists", label: "Sidebar and list" },
  { value: "spaces", label: "Its spaces" },
  { value: "ai", label: "AI" },
] as const;
type Part = (typeof PARTS)[number]["value"];

const COLUMN_WORDS: Record<string, string> = {
  record: "Its linked record",
  pages: "How many pages",
  members: "How many members",
  rooms: "How many rooms",
  updated: "When it last changed",
  visibility: "Who can open it",
  created: "When it was made",
};

function Check({ name, label, hint, on }: { name: string; label: string; hint: string; on: boolean }) {
  return (
    <label className="lib-choice">
      <input type="checkbox" name={name} defaultChecked={on} />
      <span className="lib-choice-text">
        <span className="lib-choice-label">{label}</span>
        <span className="fx-hint">{hint}</span>
      </span>
    </label>
  );
}

export function SpaceTypeEditor({ values, columns, links, faceMark, templates }: {
  values: TypeEditorValues;
  columns: readonly string[];
  links: ReadonlyArray<{ value: string; label: string }>;
  faceMark: Mark;
  /** The organisation's templates the admin can open: what a new space may start from. */
  templates: ReadonlyArray<{ id: string; title: string; spaceName: string }>;
}) {
  const first: LookDraft = { look: values.look, icon: values.icon ?? "shelf", emoji: values.emoji ?? "" };
  const [draft, setDraft] = useState<LookDraft>(first);
  const [tried, setTried] = useState(false);
  const [capped, setCapped] = useState(values.railCap !== null);
  const [plural, setPlural] = useState(values.plural);
  const [part, setPart] = useState<Part>("names");
  const unsaved = useUnsaved(`${draft.look}:${draft.icon}:${draft.emoji}:${capped}`);
  const sample = plural.trim() || "Your spaces";
  return (
    <ActionForm
      action={defineSpaceTypeAction} onError={toastRefusal("Could not save the type.")}
      className="lib-type-editor"
      onSubmit={(e) => {
        setTried(true);
        if (lookProblem(draft)) {
          e.preventDefault();
          setPart("names");
        }
      }}
      onSuccess={(state) => {
        setTried(false);
        toastNotice(state);
        unsaved.saved();
      }}
      messageAt="end"
      renderMessage={refusalOnly}
    >
      {values.key && <input type="hidden" name="key" value={values.key} />}
      {/* A field the browser refuses (a name left blank) may be in a part that is not shown: bring that part forward. */}
      <div onInvalidCapture={(e) => { const at = (e.target as HTMLElement).closest<HTMLElement>("[data-part]")?.dataset.part as Part | undefined; if (at) setPart(at); }}>
        <Tabs label="This type" flush value={part} onValueChange={(next) => setPart(next as Part)} items={PARTS.map((p) => ({ value: p.value, label: p.label }))}>
          <TabPanel value="names" data-part="names" className="lib-type-part">
            <FormSection title="Names">
              <div className="lib-type-pair">
                <Field label="One space" hint="Client, Matter, Property.">
                  <Input name="singular" required maxLength={40} defaultValue={values.singular} autoComplete="off" />
                </Field>
                <Field label="Several" hint="The sidebar's heading: Clients, Matters, Properties.">
                  <Input name="plural" required maxLength={40} value={plural} onChange={(e) => setPlural(e.target.value)} autoComplete="off" />
                </Field>
              </div>
            </FormSection>
            <FormSection title="Look" description="What its spaces wear in the sidebar and in lists, unless a space has a look of its own.">
              <LookFields choices={["face", "icon", "emoji"]} draft={draft} onChange={setDraft} preview={{ name: sample, slug: "", fallback: faceMark }} showProblem={tried} />
            </FormSection>
            <FormSection title="Colour in the graph">
              <fieldset className="lib-choices lib-tick-grid">
                <legend className="fx-sr-only">Colour in the graph</legend>
                {[1, 2, 3, 0].map((slot) => (
                  <label key={slot} className="lib-choice">
                    <input type="radio" name="graphSlot" value={slot} defaultChecked={values.graphSlot === slot} />
                    <span className="lib-choice-text">
                      <span className="lib-choice-label lib-colour-choice">
                        <LegendSwatch slot={slot} />
                        {SLOT_NAMES[slot]}
                      </span>
                    </span>
                  </label>
                ))}
              </fieldset>
            </FormSection>
          </TabPanel>

          <TabPanel value="lists" data-part="lists" className="lib-type-part">
            <FormSection title="In the sidebar">
              <fieldset className="lib-choices lib-choice-row">
                <legend className="fx-sr-only">The sidebar shows</legend>
                <label className="lib-choice">
                  <input type="radio" name="sidebar" value="all" checked={!capped} onChange={() => setCapped(false)} />
                  <span className="lib-choice-text">
                    <span className="lib-choice-label">Every space</span>
                    <span className="fx-hint">Each with its pages under it. For a handful of spaces everyone uses.</span>
                  </span>
                </label>
                <label className="lib-choice">
                  <input type="radio" name="sidebar" value="cap" checked={capped} onChange={() => setCapped(true)} />
                  <span className="lib-choice-text">
                    <span className="lib-choice-label">A few, then All {inSentence(sample)}</span>
                    <span className="fx-hint">What each person pinned and used last. For many spaces.</span>
                  </span>
                </label>
              </fieldset>
              {capped ? (
                <>
                  <Field label="How many" hint="1 to 50. About six fit a laptop's screen.">
                    <Input name="railCap" type="number" min={1} max={50} step={1} defaultValue={values.railCap ?? 6} required className="lib-narrow-field" />
                  </Field>
                  <input type="hidden" name="goLetters" value={values.goLetters ? "on" : ""} />
                </>
              ) : (
                <Check name="goLetters" label="Shortcut letters" hint="Each space gets a letter: press g, then the letter, to open it." on={values.goLetters} />
              )}
            </FormSection>
            <FormSection title="Columns in its list" description={`All ${inSentence(sample)} lists each one's name, then these.`}>
              <fieldset className="lib-choices lib-tick-grid">
                <legend className="fx-sr-only">Columns in its list</legend>
                {columns.map((c) => (
                  <label key={c} className="lib-choice">
                    <input type="checkbox" name="columns" value={c} defaultChecked={values.columns.includes(c)} />
                    <span className="lib-choice-text">
                      <span className="lib-choice-label">{COLUMN_WORDS[c] ?? c}</span>
                    </span>
                  </label>
                ))}
              </fieldset>
            </FormSection>
          </TabPanel>

          <TabPanel value="spaces" data-part="spaces" className="lib-type-part">
            <FormSection title="What a space stands for">
              <Field label="Linked to" hint="One space for each record of that kind. It cannot change while a space of this type is linked.">
                <Select name="link" defaultValue={values.link} search={false}>
                  <option value="">Nothing</option>
                  {links.map((l) => (
                    <option key={l.value} value={l.value}>{l.label}</option>
                  ))}
                </Select>
              </Field>
              <fieldset className="lib-choices lib-choice-row">
                <legend className="fx-sr-only">What its spaces may do</legend>
                <Check name="forOneParty" label="Each is for one client or company" hint="A room greets its visitors with the space's name." on={values.forOneParty} />
                <Check name="holdsRooms" label="Rooms" hint="Its pages can be shown in a room to named people outside." on={values.holdsRooms} />
                <Check name="outsideSharing" label="Sharing outside" hint="Its managers may let editors share a page outside the company." on={values.outsideSharing} />
              </fieldset>
            </FormSection>
            <FormSection title="Who can open a new one">
              <fieldset className="lib-choices lib-choice-row">
                <legend className="fx-sr-only">Who can open a new one</legend>
                {VISIBILITY_ORDER.map((v) => (
                  <label key={v} className="lib-choice">
                    <input type="radio" name="defaultVisibility" value={v} defaultChecked={values.defaultVisibility === v} />
                    <span className="lib-choice-text">
                      <span className="lib-choice-label">{VISIBILITY_COPY[v].label}</span>
                      <span className="fx-hint">{WHO_CAN_OPEN[v]}</span>
                    </span>
                  </label>
                ))}
              </fieldset>
            </FormSection>
            <FormSection title="Its pages">
              <Field label="A new space starts with" hint="A template whose pages every new space of this type gets.">
                <Select name="startingTemplateId" defaultValue={values.startingTemplateId} search={templates.length > 8}>
                  <option value="">Nothing: an empty space</option>
                  {/* One set by a manager who can open it, in a space this one cannot: kept as it is, never named (§7.5). */}
                  {values.startingTemplateId && !templates.some((t) => t.id === values.startingTemplateId) && <option value={values.startingTemplateId}>A template you cannot open</option>}
                  {templates.map((t) => (
                    <option key={t.id} value={t.id}>{`${t.title} (${t.spaceName})`}</option>
                  ))}
                </Select>
              </Field>
              <Field label="A page is stale after" hint="Days unchanged. Stale pages are listed for tidying.">
                <Input name="staleAfterDays" type="number" min={1} max={3650} step={1} defaultValue={values.staleAfterDays} required className="lib-narrow-field" />
              </Field>
            </FormSection>
          </TabPanel>

          <TabPanel value="ai" data-part="ai" className="lib-type-part">
            <FormSection title="What AI may do" description="For anyone's own Claude and for the company's agents. An AI never does more than whoever it works for may.">
              <fieldset className="lib-choices lib-choice-row">
                <legend className="fx-sr-only">What AI may do</legend>
                {AGENT_CHOICES.map((c) => (
                  <label key={c.value} className="lib-choice">
                    <input type="radio" name="agents" value={c.value} defaultChecked={values.agents === c.value} />
                    <span className="lib-choice-text">
                      <span className="lib-choice-label">{c.label}</span>
                      <span className="fx-hint">{c.hint}</span>
                    </span>
                  </label>
                ))}
              </fieldset>
            </FormSection>
            <FormSection title="When an AI names a page without linking it">
              <fieldset className="lib-choices lib-choice-row">
                <legend className="fx-sr-only">When an AI names a page without linking it</legend>
                {MENTION_CHOICES.map((c) => (
                  <label key={c.value} className="lib-choice">
                    <input type="radio" name="linkMentions" value={c.value} defaultChecked={values.linkMentions === c.value} />
                    <span className="lib-choice-text">
                      <span className="lib-choice-label">{c.label}</span>
                      <span className="fx-hint">{c.hint}</span>
                    </span>
                  </label>
                ))}
              </fieldset>
            </FormSection>
            <FormSection title="Instructions">
              <Field label="Agents read first" hint="A template agents read before writing in any space of this type, unless the space has instructions of its own.">
                <Select name="instructionsTemplateId" defaultValue={values.instructionsTemplateId} search={templates.length > 8}>
                  <option value="">Nothing for the whole type</option>
                  {values.instructionsTemplateId && !templates.some((t) => t.id === values.instructionsTemplateId) && <option value={values.instructionsTemplateId}>A template you cannot open</option>}
                  {templates.map((t) => (
                    <option key={t.id} value={t.id}>{`${t.title} (${t.spaceName})`}</option>
                  ))}
                </Select>
              </Field>
            </FormSection>
          </TabPanel>
        </Tabs>
      </div>

      <SaveBar unsaved={unsaved} always={!values.key} label={values.key ? "Save" : "Add the type"} onDiscard={() => (setDraft(first), setCapped(values.railCap !== null), setPlural(values.plural))}>
        {/* A new type has nothing saved to discard back to, so the way out is Cancel, back to the list. */}
        {!values.key && <Link className={buttonClass({ variant: "ghost" })} href="/settings/space-types">Cancel</Link>}
      </SaveBar>
    </ActionForm>
  );
}

/**
 * Deleting a type: at once while it holds no space; else its spaces move to another type first, named in the same
 * step, and the confirm says how many move and where (canon 10: a destructive action says what it discards).
 */
export function DeleteSpaceType({ typeKey, plural, held, linked, linkWords, others }: {
  typeKey: string;
  plural: string;
  held: number;
  /** How many of its spaces are linked to a record, and to what kind ("Fennec company"). */
  linked: number;
  linkWords: string | null;
  /** The types its spaces may move to, and whether each links the same kind of record (so a link is kept). */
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
