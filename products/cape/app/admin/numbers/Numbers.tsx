"use client";
import { useState } from "react";
import Link from "next/link";
import { Kbd } from "@/packages/brand/react/Kbd";
import { Switch } from "@/packages/brand/react/Choice";
import { Button, Chip } from "@/packages/brand/react/controls";
import { SettingsSection } from "@/packages/brand/react/Layouts";
import { Table, THead, TBody, Tr, Th, Td, TableEmpty, IdentCell } from "@/packages/brand/react/Table";
import { ProductMark } from "@/packages/brand/react/Lockup";
import { ApiError, errorMessage, EditorDialog, Field, Loading, useResource, request, toastFailure } from "../ui";
import AdminPage from "../AdminPage";
import { Icon, type IconName } from "@/packages/brand/react/icons";
import { Popover, PopoverContent, PopoverTrigger } from "@/packages/brand/react/Popover";
import { toast } from "@/packages/brand/react/Toaster";
import { formatRelativeTime } from "@codefox/shared/format";
import { displayNumber, numberHealth } from "../readiness";
import styles from "../Admin.module.css";
import OutsideNumbers from "./OutsideNumbers";
import StillToSetUp from "./StillToSetUp";
import { CallerPrompts, type Library } from "./Prompts";
import { PROMPT_SLOTS, type PromptSlot } from "@/lib/prompts/slots";
import { PHONE } from "@/lib/place-names";
type Option = { digit: string; label: string; target: { kind: "queue" | "voicemail" } };
type Template = "straight-to-queue" | "open-closed" | "menu";
type NumberConfig = { id: string; e164: string; label: string | null; greeting: string | null; menuTemplate: Template; menuSettings: { prompt?: string; options?: Option[]; timeoutSeconds?: number; openMessage?: string } | null; recordCalls: boolean; aiEnabled?: boolean; callerIntro?: boolean; driver?: string; prompts?: Partial<Record<PromptSlot, string>> };
/** Attaching a number names it "<Provider> <number>", a placeholder rather than a name an agent should see. */
const nameOf = (number: NumberConfig) => !number.label || /^(Telnyx|Twilio) \+\d+$/.test(number.label.trim()) ? null : number.label;
const hears = (number: NumberConfig) => number.menuTemplate === "straight-to-queue" ? "Straight to the queue"
  : number.menuTemplate === "open-closed" ? "Depends on opening hours" : `A menu with ${number.menuSettings?.options?.length ?? 0} ${number.menuSettings?.options?.length === 1 ? "choice" : "choices"}`;

type Idle = { id: string; kind: "quiet" | "outage" | "message" | "forward" | "unknown" | "external"; destinationId: string | null; choices: string[]; prices: Record<string, number | null>; voicemail: boolean | null };
type Routing = { driver: string; live: string[]; lookback: number; unconfirmed: string[]; running: boolean; idle: Idle[];
  voicemail: "closed-hours" | "no-agents" | null; lastIncoming: Record<string, string> };
const ROUTING = "/api/admin/numbers/routing";
const providerName = (driver?: string) => driver === "telnyx" ? "Telnyx" : "Twilio";
const lineName = (line: NumberConfig) => nameOf(line) ?? displayNumber(line.e164);
const shortName = (line: NumberConfig) => {
  const name = lineName(line);
  return name.length > 18 ? `${name.slice(0, 17)}…` : name;
};

function RouteCalls({ number, route, choices, live, refresh }: {
  number: NumberConfig; route: Idle; choices: NumberConfig[]; live: boolean; refresh: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  async function apply(target: NumberConfig | "cape" | null) {
    setOpen(false);
    setBusy(true);
    try {
      await request(ROUTING, "PATCH", { id: number.id, destinationId: target === "cape" ? "cape" : target?.id ?? null });
      const action = target === "cape" ? `is connected to ${PHONE}` : target ? `forwards to ${lineName(target)}` : "plays the message";
      toast(`${lineName(number)} now ${action}`, { tone: "success", description: `Confirmed by ${providerName(number.driver)}.` });
    } catch (error) {
      toastFailure("Couldn’t confirm the change", error, e => e instanceof ApiError && typeof e.body.message === "string" ? e.body.message : errorMessage(e));
    } finally { setBusy(false); refresh(); }
  }
  const action = route.kind === "forward" || route.kind === "message" ? "Change route" : "Route calls";
  return <Popover open={open} onOpenChange={setOpen}>
    <PopoverTrigger asChild><Button size="sm" loading={busy} loadingLabel="Checking…" aria-label={`${action} for ${lineName(number)}`}
      trailing={<Icon name="chevron-down" size={14} />}>{action}</Button></PopoverTrigger>
    <PopoverContent align="end" aria-label={`Calls to ${lineName(number)}`}>
      <div className={styles.stack}>
        <IdentCell title={`Calls to ${lineName(number)}`} sub={displayNumber(number.e164)} mono />
        {(route.kind === "forward" || route.kind === "message") && <div className={styles.facts}>
          <Button block onClick={() => void apply("cape")}>{route.kind === "forward" ? "Stop forwarding" : "Remove message"}</Button>
          <p>{live ? `Calls will go to ${PHONE}.` : `This line won’t ring in ${PHONE} until its provider is live.`}</p>
        </div>}
        {!live && <>
          <div className={styles.facts}>
            {choices.length ? <>
              {choices.map(line => <div key={line.id}><Button block variant="primary" leading={<Icon name="arrow-right" />}
                disabled={route.destinationId === line.id} onClick={() => void apply(line)}>
                {route.destinationId === line.id ? "Forwarding" : "Forward"} to {shortName(line)}
                {nameOf(line) && <> · {displayNumber(line.e164)}</>}
              </Button>
                <p>{providerName(number.driver)} to {shortName(line)} · {route.prices[line.id] == null ? "Rate unknown" : `USD ${route.prices[line.id]}/min at the stored rate`}</p>
              </div>)}
              <p>Both incoming rates are unknown. Caller ID can change the price.{number.driver === "twilio" && " Studio fees may apply."}</p>
            </> : <p>No live line for this client is available to receive calls.</p>}
          </div>
          <div className={styles.facts}>
            <Button block leading={<Icon name="volume" />} disabled={route.kind === "message"} onClick={() => void apply(null)}>
              {route.kind === "message" ? "Playing message" : "Set message for callers"}
            </Button>
            <p>“This line is no longer in use.” The call ends without voicemail.</p>
          </div>
        </>}
      </div>
    </PopoverContent>
  </Popover>;
}

function Incoming({ number, routing, route, destination, live }: {
  number: NumberConfig; routing: Routing | null; route?: Idle; destination?: NumberConfig; live: boolean;
}) {
  const status = (tone: "success" | "warning" | "info" | "quiet", icon: IconName, words: string, detail: string) =>
    <div aria-live="polite"><Chip tone={tone} icon={<Icon name={icon} size={14} />}>{words}</Chip><p className={styles.hint}>{detail}</p></div>;
  if (!routing) return <span className={styles.muted}>Awaiting confirmation</span>;
  if (live && !route) {
    if (!routing.running) return status("warning", "phone-off", "Can’t take calls", "Check the phone connection");
    if (routing.unconfirmed.includes(number.id)) return status("warning", "phone-off", "Route unconfirmed", "Provider check failed");
    if (!routing.live.includes(number.id)) return status("warning", "phone-off", `Not routed to ${PHONE}`, "Check the provider’s settings");
    if (routing.voicemail) return status("info", "message", `${PHONE} voicemail`, routing.voicemail === "closed-hours" ? "Outside opening hours" : "No one is on duty");
    return status("success", "phone-incoming", `Rings in ${PHONE}`, hears(number));
  }
  if (route?.kind === "forward") {
    if (!destination) return status("warning", "arrow-right", "Check forwarding", "Destination unavailable");
    const rings = routing.live.includes(destination.id);
    return status(rings ? "info" : "warning", "arrow-right", `Forwards to ${shortName(destination)}`,
      displayNumber(destination.e164) + (rings ? "" : ` · Doesn’t ring in ${PHONE}`));
  }
  if (route?.kind === "message") return status("quiet", "volume", "Plays a message", "“This line is no longer in use.”");
  if (route?.kind === "outage") return status("warning", "phone-off", "Doesn’t ring", route.voicemail
    ? `${PHONE} only collects voicemail when ${providerName(number.driver)} is live. Messages older than ${routing.lookback} hours may be missed.`
    : `Another fallback is set. ${PHONE} can’t check what callers hear.`);
  if (route?.kind === "quiet") return status("warning", "phone-off", "Doesn’t ring", "No call route");
  return status("warning", "phone-off", "Route unconfirmed", route?.kind === "external" ? "Check routing at the provider" : "Provider check unavailable");
}

export default function Numbers() {
  const resource = useResource<{ numbers: NumberConfig[]; instanceDriver: string }>("/api/admin/numbers");
  const routes = useResource<Routing>(ROUTING, 30_000);
  const library = useResource<Library>("/api/admin/prompts");
  const hours = useResource<{ weekly: unknown[] }>("/api/admin/hours");
  const [editing, setEditing] = useState<NumberConfig | null>(null);
  const numbers = resource.data?.numbers;
  const driver = resource.data?.instanceDriver;
  const provider = providerName(driver);
  const routing = routes.error || routes.data?.driver !== driver ? null : routes.data;
  const live = (n: NumberConfig) => n.driver === driver;
  const other = providerName(driver === "telnyx" ? "twilio" : "telnyx");
  const head = { title: "Numbers", description: "The numbers people call you on: what each one is called, what callers hear, and where a call can be passed on.", actions: <Link className="fx-btn fx-btn-sm" href={`/admin/provider#${driver === "twilio" ? "provider-twilio-numbers" : "provider-numbers"}`}>Add a number</Link> };
  if (!numbers) return <AdminPage {...head}><Loading resource={resource} /></AdminPage>;
  return <AdminPage {...head}>
    <StillToSetUp hasHours={hours.data ? hours.data.weekly.length > 0 : null} />
    <SettingsSection title="Incoming calls" actions={<Link className="fx-btn fx-btn-sm" href="/admin/provider">Phone provider</Link>}
      description={routing?.live?.length && numbers.some(n => !live(n))
        ? `${provider} is live. ${other} numbers need forwarding to reach your team.` : `${provider} is the selected phone provider.`}>
      {!routing && !routes.loading && <Button size="sm" onClick={() => { resource.refresh(); routes.refresh(); }}>Check routes again</Button>}
      <Table embedded stack caption="Incoming calls by number">
        <THead><Tr><Th>Number</Th><Th>Provider</Th><Th>What callers get</Th><Th><span className="fx-sr-only">Actions</span></Th></Tr></THead>
        <TBody>{!numbers.length ? <TableEmpty columns={4} bare headingLevel={3} title="No numbers yet."
            hint={`Connect a number from your ${provider} account to take calls.`}
            action={<Link className="fx-btn fx-btn-sm" href="/admin/provider">Open Phone provider</Link>} />
          : [...numbers].sort((a, b) => Number(live(b)) - Number(live(a))).map(number => {
            const route = routing?.idle.find(row => row.id === number.id);
            const health = numberHealth(number, { instanceDriver: driver ?? null, hoursSet: hours.data ? hours.data.weekly.length > 0 : null });
            const last = routing?.lastIncoming[number.id];
            return <Tr key={number.id} onOpen={live(number) && !route ? () => setEditing(number) : undefined}>
              <Td><IdentCell title={nameOf(number) ?? "No name yet"} sub={displayNumber(number.e164)} mono />
                {last && <p className={styles.hint}>Last incoming call {formatRelativeTime(last)}</p>}</Td>
              <Td label="Provider"><div className={styles.row}>{providerName(number.driver)}{routing?.live?.includes(number.id) && <Chip tone="success" size="sm">Live</Chip>}</div></Td>
              <Td label="Calls"><Incoming number={number} routing={routing} route={route} live={live(number)}
                destination={numbers.find(n => n.id === route?.destinationId)} /></Td>
              <Td align="end" className={styles.numberActions}>{live(number) && !route ? <div>
                <Button size="sm" onClick={() => setEditing(number)} aria-label={`Edit line ${displayNumber(number.e164)}`}>Edit line</Button>
                {health.tone === "warn" && <p className={styles.hint}>{health.words}</p>}
              </div> : route && !["external", "unknown"].includes(route.kind) ?
                <RouteCalls number={number} route={route} choices={numbers.filter(n => route.choices.includes(n.id))}
                  live={live(number)} refresh={routes.refresh} />
                : <Button size="sm" loading={routes.loading} onClick={routes.refresh}>Check again</Button>}</Td>
            </Tr>;
          })}</TBody>
      </Table>
    </SettingsSection>

    <OutsideNumbers />

    <EditorDialog key={editing?.id ?? "none"} size="lg" open={!!editing} onClose={() => setEditing(null)} title={editing ? (nameOf(editing) ?? displayNumber(editing.e164)) : ""}
      description={editing ? `${displayNumber(editing.e164)}: what your team sees when it rings, and what callers hear.` : undefined}
      savedLabel={editing ? `${displayNumber(editing.e164)} saved.` : null} initial={editing ?? ({} as NumberConfig)}
      onSaved={saved => resource.setData(current => current ? { ...current, numbers: current.numbers.map(item => item.id === saved.id ? saved : item) } : current)}
      save={async draft => {
        const { label, greeting, menuTemplate, menuSettings, recordCalls, aiEnabled, callerIntro } = draft;
        // Every slot, so a slot set back to the number's own words unlinks its prompt.
        const prompts = Object.fromEntries(PROMPT_SLOTS.map(slot => [slot, draft.prompts?.[slot] ?? null]));
        return (await request<{ number: NumberConfig }>(`/api/admin/numbers/${encodeURIComponent(draft.id)}`, "PATCH", { label, greeting, menuTemplate, menuSettings: menuTemplate === "straight-to-queue" ? null
          // The engine's open-closed schema is strict: an empty message is omitted, not sent as "".
          : menuTemplate === "open-closed" ? (menuSettings?.openMessage?.trim() ? { openMessage: menuSettings.openMessage } : {}) : menuSettings, recordCalls, aiEnabled, callerIntro, prompts })).number;
      }}>{(draft, set) => <>
      <h3 className={styles.formHead}>What your team sees</h3>
      <div className={styles.withAside}>
        <div className={styles.fields}>
          <Field name="label" label="Name" hint="The company or brand the caller rang, shown to your team as the call rings.">{props => <input {...props} className="fx-input" value={draft.label ?? ""} onChange={e => set({ ...draft, label: e.target.value })} />}</Field>
          <Field name="greeting" label="How to answer" hint={`The words your team says when they pick up. Shown to them as the call rings; callers never hear it from ${PHONE}.`}>{props => <textarea {...props} className="fx-textarea" value={draft.greeting ?? ""} onChange={e => set({ ...draft, greeting: e.target.value })} />}</Field>
        </div>
        <div aria-label="What your team sees when it rings" role="group"><div className={styles.preview}>
          <div className={styles.previewTop}><span className={styles.previewMark} aria-hidden><ProductMark app="cape" size={30} /></span><span className={styles.previewKicker}>Incoming call</span></div>
          <strong className={styles.previewBrand}>{draft.label || "No name yet"}</strong><span className={styles.previewLine}>called {displayNumber(draft.e164 ?? "")}</span>
          <p className={styles.previewGreeting}><span aria-hidden>Say</span><span>{draft.greeting || "No greeting yet"}</span></p><span className={styles.previewAccept} aria-hidden>Accept<Kbd aria-hidden>A</Kbd></span></div>
          <p className={styles.previewCaption}>As your team sees it. It changes as you type.</p></div>
      </div>

      <h3 className={styles.formHead}>What callers hear</h3>
      <Field name="menuTemplate" label="When someone calls" width="medium">{props => <select {...props} className="fx-select" value={draft.menuTemplate} onChange={e => {
        const menuTemplate = e.target.value as Template;
        set({ ...draft, menuTemplate, menuSettings: menuTemplate === "menu" ? { prompt: "", options: [{ digit: "1", label: "", target: { kind: "queue" } }], timeoutSeconds: 5 } : menuTemplate === "open-closed" ? {} : null });
      }}><option value="straight-to-queue">Straight to the queue</option><option value="open-closed">Depends on opening hours</option><option value="menu">A menu: press 1 to 5</option></select>}</Field>
      {draft.menuTemplate === "open-closed" && <><p className={styles.explain}>While you are open, callers hear the welcome message below and join the queue. While you are closed, they hear the closed message and can leave a voicemail. <Link href="/admin/hours">Opening hours</Link> sets when.</p>
        {!draft.prompts?.welcome && <Field name="menuSettings.openMessage" label="Welcome message (optional)">{props => <textarea {...props} className="fx-textarea" value={draft.menuSettings?.openMessage ?? ""} onChange={e => set({ ...draft, menuSettings: { openMessage: e.target.value } })} />}</Field>}</>}
      {draft.menuTemplate === "menu" && <div className={styles.menuOptions}>
        {!draft.prompts?.menu && <Field name="menuSettings.prompt" label="What the menu says" hint="For example “For sales press 1, for support press 2.”">{props => <textarea {...props} className="fx-textarea" required value={draft.menuSettings?.prompt ?? ""} onChange={e => set({ ...draft, menuSettings: { ...draft.menuSettings, prompt: e.target.value } })} />}</Field>}
        <Field name="menuSettings.timeoutSeconds" label="Time to press a key (seconds)" hint="1 to 10 seconds. Default 5." width="short">{props => <input {...props} className="fx-input" type="number" min={1} max={10} required value={draft.menuSettings?.timeoutSeconds ?? 5} onChange={e => set({ ...draft, menuSettings: { ...draft.menuSettings, timeoutSeconds: e.target.valueAsNumber } })} />}</Field>
        {(draft.menuSettings?.options ?? []).map((option, index, options) => {
          const update = (patch: Partial<Option>) => set({ ...draft, menuSettings: { ...draft.menuSettings, options: options.map((item, i) => i === index ? { ...item, ...patch } : item) } });
          return <div className={styles.option} key={index}>
            <Field name={`menuSettings.options.${index}.digit`} label="Key" hiddenSuffix={`for choice ${index + 1}`}>{props => <select {...props} className="fx-select" value={option.digit} onChange={e => update({ digit: e.target.value })}>{[1, 2, 3, 4, 5].map(digit => <option key={digit} value={digit} disabled={options.some((other, i) => i !== index && other.digit === String(digit))}>{digit}</option>)}</select>}</Field>
            <Field name={`menuSettings.options.${index}.label`} label="Choice" hiddenSuffix={`${index + 1}`}>{props => <input {...props} className="fx-input" required value={option.label} placeholder="Sales" onChange={e => update({ label: e.target.value })} />}</Field>
            <Field name={`menuSettings.options.${index}.target.kind`} label="Goes to" hiddenSuffix={`for choice ${index + 1}`}>{props => <select {...props} className="fx-select" value={option.target.kind} onChange={e => update({ target: { kind: e.target.value as "queue" | "voicemail" } })}><option value="queue">The queue</option><option value="voicemail">Voicemail</option></select>}</Field>
            <button type="button" className="fx-btn" disabled={options.length === 1} title={options.length === 1 ? "A menu needs at least one choice" : undefined} aria-label={`Remove choice ${index + 1}`} onClick={() => set({ ...draft, menuSettings: { ...draft.menuSettings, options: options.filter((_, i) => i !== index) } })}>Remove</button>
          </div>;
        })}
        <button type="button" className={`fx-btn fx-btn-sm ${styles.addOption}`} disabled={(draft.menuSettings?.options?.length ?? 0) >= 5} title={(draft.menuSettings?.options?.length ?? 0) >= 5 ? "A menu has at most 5 choices" : undefined} onClick={() => {
          const options = draft.menuSettings?.options ?? [];
          const digit = ["1", "2", "3", "4", "5"].find(value => !options.some(option => option.digit === value))!;
          set({ ...draft, menuSettings: { ...draft.menuSettings, options: [...options, { digit, label: "", target: { kind: "queue" } }] } });
        }}>Add a choice</button>
      </div>}
      {draft.callerIntro !== undefined && <Switch label="Welcome message and hold music" checked={draft.callerIntro} onChange={e => set({ ...draft, callerIntro: e.target.checked })}
        description="Off: callers hear ringing until someone answers, as when calling a mobile. The recording notice is set under Recording and AI." />}
      {library.data ? <CallerPrompts template={draft.menuTemplate} value={draft.prompts ?? {}} onChange={prompts => set({ ...draft, prompts })}
        library={library.data} onLibrary={update => library.setData(current => current ? update(current) : current)} /> : <Loading resource={library} shape="inline" />}

      <h3 className={styles.formHead}>Recording and AI</h3>
      <Switch label="Record calls on this number" checked={draft.recordCalls} onChange={e => set({ ...draft, recordCalls: e.target.checked })}
        description="Recording must also be on under Recording and AI." />
      <Switch label="Send this number’s calls to AI" checked={draft.aiEnabled !== false} onChange={e => set({ ...draft, aiEnabled: e.target.checked })}
        description="Transcripts must also be on under Recording and AI." />
    </>}</EditorDialog>
  </AdminPage>;
}
