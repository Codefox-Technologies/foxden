"use client";
import { Kbd } from "@/packages/brand/react/Kbd";
import Link from "next/link";
import { Editor, Field, Loading, request, useResource } from "../ui";
import AdminPage from "../AdminPage";
import { EmptyState } from "../../components/States";
import { ProductMark } from "@/packages/brand/react/Lockup";
import { ReadinessStrip, Readout } from "../Instruments";
import { displayNumber, numberReadiness } from "../readiness";
import styles from "../Admin.module.css";
import { CallerPrompts, type Library } from "./Prompts";
import { PROMPT_SLOTS, type PromptSlot } from "@/lib/prompts/slots";
type Option = { digit: string; label: string; target: { kind: "queue" | "voicemail" } };
type NumberConfig = { id: string; e164: string; label: string | null; greeting: string | null; menuTemplate: "straight-to-queue" | "open-closed" | "menu"; menuSettings: { prompt?: string; options?: Option[]; timeoutSeconds?: number; openMessage?: string } | null; recordCalls: boolean; aiEnabled?: boolean; callerIntro?: boolean; driver?: string; prompts?: Partial<Record<PromptSlot, string>> };
export default function Numbers() {
  const resource = useResource<{ numbers: NumberConfig[]; instanceDriver?: string }>("/api/admin/numbers");
  // 0078: the tenant's prompt library and whether AI voice is available here — shared by every number's editor.
  const library = useResource<Library>("/api/admin/prompts");
  // Only for the open/closed LED: a number routed by hours with no weekly hours is always closed.
  const hours = useResource<{ weekly: unknown[] }>("/api/admin/hours");
  const hoursSet = hours.data ? hours.data.weekly.length > 0 : null;
  const readinessOf = (number: NumberConfig) => numberReadiness(number, { instanceDriver: resource.data?.instanceDriver ?? null, hoursSet });
  const ready = resource.data?.numbers.filter(number => readinessOf(number).ready).length ?? 0;
  const head = { title: "Numbers", description: "Each number’s brand and greeting are what the agent sees on the incoming call, before they answer.",
    scope: resource.data?.numbers.length ? <Readout value={ready} unit={`/${resource.data.numbers.length}`} label="numbers ready" detail={ready === resource.data.numbers.length ? "All ready for calls" : `${resource.data.numbers.length - ready} need${resource.data.numbers.length - ready === 1 ? "s" : ""} attention`} /> : undefined };
  if (!resource.data) return <AdminPage {...head}><Loading resource={resource} /></AdminPage>;
  return <AdminPage {...head}>{!resource.data.numbers.length && <EmptyState title="No numbers yet.">Add one in <Link href="/admin/provider">Provider</Link>: it lists the numbers on your {resource.data.instanceDriver === "telnyx" ? "Telnyx" : "Twilio"} account and points the one you choose at Cape. It then appears here for its brand and greeting.</EmptyState>}{resource.data.numbers.map(number => <Editor key={number.id} initial={number} title={number.e164}
    // The LEDs read the saved number: a draft is not a ready line until it is saved.
    heading={number.label || "Unlabelled number"}
    onSaved={saved => resource.setData(current => current ? { ...current, numbers: current.numbers.map(item => item.id === saved.id ? saved : item) } : current)}
    description={<><span className={styles.mono}>{displayNumber(number.e164)}</span> · brand, greeting, what callers hear first, and whether calls on this number are recorded and sent to AI.</>}
    aside={draft => <div aria-label="Offer card preview" role="group"><div className={styles.preview}>
      <div className={styles.previewTop}><span className={styles.previewMark} aria-hidden><ProductMark app="cape" size={30} /></span><span className={styles.previewKicker}>Incoming call</span></div>
      <strong className={styles.previewBrand}>{draft.label || "Unlabelled number"}</strong><span className={styles.previewLine}>called {displayNumber(draft.e164)}</span>
      <p className={styles.previewGreeting}><span aria-hidden>Say</span><span>{draft.greeting || "No greeting set"}</span></p><span className={styles.previewAccept} aria-hidden>Accept<Kbd aria-hidden>A</Kbd></span></div>
      <p className={styles.previewCaption}>Preview of the agent’s offer card. It changes as you type.</p></div>}
    save={async draft => {
    const { label, greeting, menuTemplate, menuSettings, recordCalls, aiEnabled, callerIntro } = draft;
    // 0078: every slot, so a slot set back to the number's own words unlinks its prompt.
    const prompts = Object.fromEntries(PROMPT_SLOTS.map(slot => [slot, draft.prompts?.[slot] ?? null]));
    return (await request<{ number: NumberConfig }>(`/api/admin/numbers/${encodeURIComponent(number.id)}`, "PATCH", { label, greeting, menuTemplate, menuSettings: menuTemplate === "straight-to-queue" ? null
      // The engine's open-closed schema is strict: an empty message is omitted, not sent as "".
      : menuTemplate === "open-closed" ? (menuSettings?.openMessage?.trim() ? { openMessage: menuSettings.openMessage } : {}) : menuSettings, recordCalls, aiEnabled, callerIntro, prompts })).number;
  }}>{(draft, set) => <>
    <ReadinessStrip label={`Readiness of ${number.e164}`} leds={readinessOf(number).leds} />
    <Field name="label" label="Brand label">{props => <input {...props} className="fx-input" value={draft.label ?? ""} onChange={e => set({ ...draft, label: e.target.value })} />}</Field>
    <Field name="greeting" label="Agent greeting" hint="The exact words the agent says when they answer.">{props => <textarea {...props} className="fx-textarea" value={draft.greeting ?? ""} onChange={e => set({ ...draft, greeting: e.target.value })} />}</Field>
    <Field name="menuTemplate" label="Menu template" width="medium">{props => <select {...props} className="fx-select" value={draft.menuTemplate} onChange={e => {
      const menuTemplate = e.target.value as NumberConfig["menuTemplate"];
      set({ ...draft, menuTemplate, menuSettings: menuTemplate === "menu" ? { prompt: "", options: [{ digit: "1", label: "", target: { kind: "queue" } }], timeoutSeconds: 5 } : menuTemplate === "open-closed" ? {} : null });
    }}><option value="straight-to-queue">Straight to queue</option><option value="open-closed">Open / closed by hours</option><option value="menu">1–5 menu</option></select>}</Field>
    {draft.menuTemplate === "open-closed" && <><p className={styles.explain}>During open hours callers hear the optional message, then join the queue. Outside them they hear the closed message, then leave a voicemail. The schedule is set in Hours.</p>{!draft.prompts?.welcome && <Field name="menuSettings.openMessage" label="Message during open hours (optional)">{props => <textarea {...props} className="fx-textarea" value={draft.menuSettings?.openMessage ?? ""} onChange={e => set({ ...draft, menuSettings: { openMessage: e.target.value } })} />}</Field>}</>}
    {draft.menuTemplate === "menu" && <div className={styles.menuOptions}>
      {/* 0078: a library prompt chosen for the menu slot below replaces these words. */}
      {!draft.prompts?.menu && <Field name="menuSettings.prompt" label="Menu prompt">{props => <textarea {...props} className="fx-textarea" required value={draft.menuSettings?.prompt ?? ""} onChange={e => set({ ...draft, menuSettings: { ...draft.menuSettings, prompt: e.target.value } })} />}</Field>}
      <Field name="menuSettings.timeoutSeconds" label="Menu timeout (seconds)" hint="Wait 1–10 seconds for a keypress." width="short">{props => <input {...props} className="fx-input" type="number" min={1} max={10} required value={draft.menuSettings?.timeoutSeconds ?? 5} onChange={e => set({ ...draft, menuSettings: { ...draft.menuSettings, timeoutSeconds: e.target.valueAsNumber } })} />}</Field>
      {(draft.menuSettings?.options ?? []).map((option, index, options) => {
        const update = (patch: Partial<Option>) => set({ ...draft, menuSettings: { ...draft.menuSettings, options: options.map((item, i) => i === index ? { ...item, ...patch } : item) } });
        return <div className={styles.option} key={index}>
          <Field name={`menuSettings.options.${index}.digit`} label={`Key ${index + 1}`}>{props => <select {...props} className="fx-select" value={option.digit} onChange={e => update({ digit: e.target.value })}>{[1, 2, 3, 4, 5].map(digit => <option key={digit} value={digit} disabled={options.some((other, i) => i !== index && other.digit === String(digit))}>{digit}</option>)}</select>}</Field>
          <Field name={`menuSettings.options.${index}.label`} label={`Option ${index + 1} label`}>{props => <input {...props} className="fx-input" required value={option.label} onChange={e => update({ label: e.target.value })} />}</Field>
          <Field name={`menuSettings.options.${index}.target.kind`} label={`Option ${index + 1} destination`}>{props => <select {...props} className="fx-select" value={option.target.kind} onChange={e => update({ target: { kind: e.target.value as "queue" | "voicemail" } })}><option value="queue">Queue</option><option value="voicemail">Voicemail</option></select>}</Field>
          <button type="button" className="fx-btn" disabled={options.length === 1} onClick={() => set({ ...draft, menuSettings: { ...draft.menuSettings, options: options.filter((_, i) => i !== index) } })}>Remove option {index + 1}</button>
        </div>;
      })}
      <button type="button" className={`fx-btn fx-btn-sm ${styles.addOption}`} disabled={(draft.menuSettings?.options?.length ?? 0) >= 5} onClick={() => {
        const options = draft.menuSettings?.options ?? [];
        const digit = ["1", "2", "3", "4", "5"].find(value => !options.some(option => option.digit === value))!;
        set({ ...draft, menuSettings: { ...draft.menuSettings, options: [...options, { digit, label: "", target: { kind: "queue" } }] } });
      }}>Add option</button>
    </div>}
    {/* 0094: Bastian, — off, a caller hears ringing until answered, as when calling a mobile. */}
    {draft.callerIntro !== undefined && <Field name="callerIntro" label="Caller intro" width="short"
      hint="On: the welcome message, then hold music while the caller waits. Off: no welcome, and the caller hears ringing until someone answers. The recording notice is set under Recording.">{props =>
      <select {...props} className="fx-select" value={String(draft.callerIntro)} onChange={e => set({ ...draft, callerIntro: e.target.value === "true" })}><option value="true">On</option><option value="false">Off</option></select>}</Field>}
    {library.data ? <CallerPrompts template={draft.menuTemplate} value={draft.prompts ?? {}} onChange={prompts => set({ ...draft, prompts })}
      library={library.data} onLibrary={update => library.setData(current => current ? update(current) : current)} /> : <Loading resource={library} shape="inline" />}
    <Field name="recordCalls" label="Record calls on this number" width="short">{props => <select {...props} className="fx-select" value={String(draft.recordCalls)} onChange={e => set({ ...draft, recordCalls: e.target.value === "true" })}><option value="true">On</option><option value="false">Off</option></select>}</Field>
    {/* Plan 05 A1: a call is transcribed only while Settings → AI is on and its number (and queue) send to AI too. */}
    <Field name="aiEnabled" label="Send calls to AI" hint="Only while Settings → AI is on." width="short">{props => <select {...props} className="fx-select" value={String(draft.aiEnabled !== false)} onChange={e => set({ ...draft, aiEnabled: e.target.value === "true" })}><option value="true">On</option><option value="false">Off</option></select>}</Field>
  </>}</Editor>)}</AdminPage>;
}
