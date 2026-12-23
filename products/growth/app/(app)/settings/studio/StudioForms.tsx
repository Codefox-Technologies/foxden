"use client";

import { useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { ActionForm, answerOf } from "@/components/shell/answers";
import { SubmitButton } from "@/packages/brand/react/ActionForm";
import { Switch } from "@/packages/brand/react/Choice";
import { Button, buttonClass, Chip, Select } from "@/packages/brand/react/controls";
import { Field } from "@/packages/brand/react/Form";
import { FormActions } from "@/packages/brand/react/FormLayout";
import { Input, Textarea } from "@/packages/brand/react/inputs";
import { Proposal } from "@/packages/brand/react/Proposal";
import { TagInput } from "@/packages/brand/react/TagInput";
import { toast } from "@/packages/brand/react/Toaster";
import { VOICE_FROM_SITE, VOICE_LIMITS } from "@/lib/studio/words";
import type { VoiceProposal } from "@/lib/studio/voice-from-site";
import { VoiceFromSiteAsk, type ProposeFromSite } from "@/components/studio/VoiceFromSite";
import type { VoiceState } from "./actions";

type Run<S extends ActionState = ActionState> = (prev: S, form: FormData) => Promise<S>;

export interface VoiceValues {
  version: number | null;
  tone: string;
  useWords: string[];
  avoidWords: string[];
  signOff: string;
  examples: Array<{ label: string; text: string }>;
  hashtags: string[];
}

export function VoiceForm({ voice, pastCampaigns, save, undo, fromSite }: { voice: VoiceValues; pastCampaigns: Array<{ id: string; name: string; text: string }>; save: Run<VoiceState>; undo: (version: number) => Promise<VoiceState>; /** Given only while AI's best tier is ready. */ fromSite?: ProposeFromSite }) {
  const router = useRouter();
  // A new key after each save puts the form back on the values the page now holds.
  const [round, setRound] = useState(0);
  const saved = (state: VoiceState) => {
    const before = state.before;
    toast(state.notice ?? "Saved.", {
      tone: "success",
      ...(state.version && before !== undefined && before !== null
        ? {
            action: {
              label: "Undo",
              onClick: async () => {
                const done = await answerOf(undo(before));
                toast(done.error ?? done.notice ?? "Put back.", { tone: done.error ? "danger" : "success" });
                router.refresh();
                setRound((r) => r + 1);
              },
            },
          }
        : {}),
    });
    router.refresh();
  };
  return <VoiceFields key={`${voice.version ?? 0}:${round}`} voice={voice} pastCampaigns={pastCampaigns} save={save} saved={saved} {...(fromSite ? { fromSite } : {})} />;
}

function VoiceFields({ voice, pastCampaigns, save, saved, fromSite }: { voice: VoiceValues; pastCampaigns: Array<{ id: string; name: string; text: string }>; save: Run<VoiceState>; saved: (state: VoiceState) => void; fromSite?: ProposeFromSite }) {
  const [tone, setTone] = useState(voice.tone);
  const [useWords, setUseWords] = useState(voice.useWords);
  const [avoidWords, setAvoidWords] = useState(voice.avoidWords);
  const [examples, setExamples] = useState(voice.examples.length ? voice.examples : []);
  // Each part is dropped on Use it or Keep mine, and none is saved until Save.
  const [proposed, setProposed] = useState<{ tone: string | null; useWords: string[] | null; avoidWords: string[] | null; examples: Array<{ label: string; text: string }>; kept: boolean }>({ tone: null, useWords: null, avoidWords: null, examples: [], kept: false });
  const set = (i: number, part: Partial<{ label: string; text: string }>) => setExamples((all) => all.map((e, j) => (j === i ? { ...e, ...part } : e)));
  // A new reading (null) takes the last site's proposals away before its own arrive.
  const take = (proposal: VoiceProposal | null) =>
    setProposed(
      proposal
        ? { tone: proposal.tone || null, useWords: proposal.useWords.length ? proposal.useWords : null, avoidWords: proposal.avoidWords.length ? proposal.avoidWords : null, examples: proposal.examples, kept: false }
        : { tone: null, useWords: null, avoidWords: null, examples: [], kept: false },
    );
  const settle = (part: Partial<typeof proposed>, used?: string) => {
    const next = { ...proposed, ...part, kept: proposed.kept || !used };
    setProposed(next);
    if (!used) return;
    const left = next.tone !== null || next.useWords !== null || next.avoidWords !== null || next.examples.length > 0;
    toast(left || next.kept ? used : VOICE_FROM_SITE.allIn, { tone: "success" });
  };
  /**
   * A word is one the voice uses or one it avoids, never both (the save refuses both): taking a list clears its
   * words from the other.
   */
  const without = (list: string[], words: readonly string[]) => {
    const out = new Set(words.map((w) => w.toLowerCase()));
    return list.filter((w) => !out.has(w.toLowerCase()));
  };
  const wordsProposal = (words: string[], label: string, use: () => void, keep: () => void) => (
    <Proposal aria-label={label} onUse={use} onKeep={keep}>
      <span className="growth-chips">
        {words.map((w) => (
          <Chip key={w} size="sm" tone="accent">
            {w}
          </Chip>
        ))}
      </span>
    </Proposal>
  );
  const full = examples.length >= VOICE_LIMITS.examples;
  return (
    <ActionForm action={save} onSuccess={saved} footer={<FormActions><SubmitButton className={buttonClass({ variant: "primary" })} pendingLabel="Saving…">Save the voice</SubmitButton></FormActions>}>
      <input type="hidden" name="version" value={voice.version ?? ""} />
      <div className="growth-stack">
        {fromSite ? <VoiceFromSiteAsk propose={fromSite} onProposal={take} /> : null}
        <Field label="Tone" hint="How you sound, in a sentence or two.">
          <Textarea name="tone" value={tone} onValueChange={setTone} maxLength={VOICE_LIMITS.tone} showCount autoGrow />
        </Field>
        {proposed.tone !== null ? (
          <Proposal
            aria-label="Proposed tone"
            {...(tone.trim() ? { diff: { before: tone, after: proposed.tone } } : {})}
            onUse={() => {
              setTone(proposed.tone ?? "");
              settle({ tone: null }, VOICE_FROM_SITE.usedTone);
            }}
            onKeep={() => settle({ tone: null })}
          >
            {tone.trim() ? undefined : proposed.tone}
          </Proposal>
        ) : null}
        <Field label="Words we use" hint={`Up to ${VOICE_LIMITS.words}. Press Enter or a comma after each.`}>
          <TagInput name="use_words" value={useWords} onValueChange={setUseWords} max={VOICE_LIMITS.words} />
        </Field>
        {proposed.useWords
          ? wordsProposal(
              proposed.useWords,
              "Proposed words we use",
              () => {
                setUseWords(proposed.useWords ?? []);
                setAvoidWords((all) => without(all, proposed.useWords ?? []));
                settle({ useWords: null }, VOICE_FROM_SITE.usedWords);
              },
              () => settle({ useWords: null }),
            )
          : null}
        <Field label="Words we avoid" hint="Check points out each one an email holds.">
          <TagInput name="avoid_words" value={avoidWords} onValueChange={setAvoidWords} max={VOICE_LIMITS.words} />
        </Field>
        {proposed.avoidWords
          ? wordsProposal(
              proposed.avoidWords,
              "Proposed words we avoid",
              () => {
                setAvoidWords(proposed.avoidWords ?? []);
                setUseWords((all) => without(all, proposed.avoidWords ?? []));
                settle({ avoidWords: null }, VOICE_FROM_SITE.usedWords);
              },
              () => settle({ avoidWords: null }),
            )
          : null}
        <Field label="Sign-off" hint="How an email ends, such as The Larkmoor team.">
          <Input name="sign_off" defaultValue={voice.signOff} maxLength={VOICE_LIMITS.signOff} />
        </Field>
        <Field label="Hashtags we use" hint={`Up to ${VOICE_LIMITS.hashtags}, such as #racking. A post drafted in the studio carries no other hashtags than these, its brief's and its series'.`}>
          <TagInput name="hashtags" defaultValue={voice.hashtags} max={VOICE_LIMITS.hashtags} />
        </Field>
        {examples.map((e, i) => (
          <div key={i} className="growth-stack">
            <Field label={`Example ${i + 1}: its label`}>
              <Input name="example_label" value={e.label} maxLength={VOICE_LIMITS.exampleLabel} onChange={(ev) => set(i, { label: ev.currentTarget.value })} />
            </Field>
            <Field label={`Example ${i + 1}: the words`} hint="A passage written the way you write.">
              <Textarea name="example_text" value={e.text} maxLength={VOICE_LIMITS.exampleText} showCount autoGrow maxRows={10} onValueChange={(text) => set(i, { text })} />
            </Field>
            <div className="growth-actions">
              <Button size="sm" variant="secondary" onClick={() => setExamples((all) => all.filter((_, j) => j !== i))}>
                Remove example {i + 1}
              </Button>
            </div>
          </div>
        ))}
        {proposed.examples.map((e, i) => (
          <Proposal
            key={`${e.label}:${i}`}
            aria-label={`Proposed example: ${e.label || "an example line"}`}
            meta={e.label || undefined}
            {...(full
              ? {}
              : {
                  onUse: () => {
                    setExamples((all) => (all.length < VOICE_LIMITS.examples ? [...all, { label: e.label, text: e.text }] : all));
                    settle({ examples: proposed.examples.filter((_, j) => j !== i) }, VOICE_FROM_SITE.usedExample);
                  },
                })}
            onKeep={() => settle({ examples: proposed.examples.filter((_, j) => j !== i) })}
          >
            <p className="growth-voice-sign">{e.text}</p>
            {full ? <p className="growth-muted">{VOICE_FROM_SITE.examplesFull}</p> : null}
          </Proposal>
        ))}
        {examples.length < VOICE_LIMITS.examples ? (
          <div className="growth-actions">
            <Button size="sm" onClick={() => setExamples((all) => [...all, { label: "", text: "" }])}>
              Add an example
            </Button>
            {pastCampaigns.length ? (
              <Select
                aria-label="Add an example from a past email"
                value=""
                onChange={(ev) => {
                  const c = pastCampaigns.find((p) => p.id === ev.currentTarget.value);
                  if (c) setExamples((all) => [...all, { label: c.name.slice(0, VOICE_LIMITS.exampleLabel), text: c.text.slice(0, VOICE_LIMITS.exampleText) }]);
                }}
              >
                <option value="">Add from a past email</option>
                {pastCampaigns.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </Select>
            ) : null}
          </div>
        ) : null}
      </div>
    </ActionForm>
  );
}

export function PicturesLineForm({ on, label, save }: { on: boolean; label: string; save: Run }) {
  return <SwitchForm save={save} hidden={<input type="hidden" name="say_ai_pictures_shown" value="1" />} name="say_ai_pictures" on={on} label={label} />;
}

/** A rule that changes what the team may publish is changed with Save, never by a touch. */
function SwitchForm({ save, hidden, name, value, on, label }: { save: Run; hidden: ReactNode; name: string; value?: string; on: boolean; label: string }) {
  const router = useRouter();
  return (
    <ActionForm
      action={save}
      onSuccess={(state) => {
        toast(state.notice ?? "Saved.", { tone: "success" });
        router.refresh();
      }}
      footer={<FormActions><SubmitButton className={buttonClass({ variant: "secondary" })} pendingLabel="Saving…">Save</SubmitButton></FormActions>}
    >
      {hidden}
      <Switch name={name} {...(value ? { value } : {})} defaultChecked={on} label={label} />
    </ActionForm>
  );
}

export function SourcesForm({ sources, save }: { sources: Array<{ source: string; label: string; on: boolean }>; save: Run }) {
  const router = useRouter();
  return (
    <ActionForm
      action={save}
      onSuccess={(state) => {
        toast(state.notice ?? "Saved.", { tone: "success" });
        router.refresh();
      }}
      footer={<FormActions><SubmitButton className={buttonClass({ variant: "secondary" })} pendingLabel="Saving…">Save</SubmitButton></FormActions>}
    >
      <div className="growth-stack-tight">
        {sources.map((s) => (
          <div key={s.source}>
            <input type="hidden" name={`${s.source}_shown`} value="1" />
            <Switch name={s.source} defaultChecked={s.on} label={s.label} />
          </div>
        ))}
      </div>
    </ActionForm>
  );
}

export function QuotesRuleForm({ on, label, save }: { on: boolean; label: string; save: Run }) {
  return <SwitchForm save={save} hidden={<input type="hidden" name="quotes_need_release" value="off" />} name="quotes_need_release" value="on" on={on} label={label} />;
}
