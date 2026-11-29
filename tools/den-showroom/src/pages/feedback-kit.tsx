import { useEffect, useRef, useState, type ReactNode } from "react";
import { Alert, Banner, Insight, Progress, ProgressRing, Count, Badge, Meter, RouteError, NotFound, NoAccess, ReadOnlyNote, NavProgress, type NoticeTone, type MeasureTone } from "@brand/react/Notice";
import type { ControlSize } from "@brand/react/vocabulary";
import { Button, IconButton } from "@brand/react/controls";
import { Icon } from "@brand/react/icons";
import { Link } from "@brand/react/Link";
import { PlaygroundNote } from "@brand/react/PlaygroundNote";
import { Avatar } from "@brand/react/Avatar";
import { MachineLine } from "@brand/react/MachineLine";
import { LevelMeter, type LevelTrack } from "@brand/react/LevelMeter";
import { paintMeter } from "@brand/react/level-meter";
import { toast } from "@brand/react/Toaster";
import { Force, InUse, Page, Section, Specimen } from "../kit";
import { Preview } from "../examples";

/** Feedback specimens and a working Arctic summary, using only library parts.
 * Local state is demonstration state, never a change to a product's records.
 */
const tones: NoticeTone[] = ["plain", "info", "success", "warning", "danger"];
const sizes: ControlSize[] = ["touch", "default", "sm", "xs"];
const measures: MeasureTone[] = ["accent", "success", "warning", "danger"];
const messages: Record<NoticeTone, { title: string; body: string }> = {
  plain: { title: "Next step", body: "Send the redline to Dana by 3 November, copying Raj on the onboarding terms." },
  info: { title: "Waiting for Marcus", body: "Priya has signed. Marcus received his signing link at 11:42." },
  success: { title: "Response restored", body: "The response is back in the summary and counts towards your results." },
  warning: { title: "Calendar needs reconnecting", body: "Reconnect your calendar so the notetaker can join upcoming meetings." },
  danger: { title: "Recording could not be saved", body: "Download the recording now to keep a copy, then try uploading it again." },
};
const narrow = { width: "100%", maxWidth: 280 } as const;
function Grid({ children }: { children: ReactNode }) { return <div className="sr-grid">{children}</div>; }
/** A level fed a speech-like wobble ten times a second, painted the way a product's sampler paints it. */
function LiveLevel({ track = "plain", tone, at = 0.55 }: { track?: LevelTrack; tone?: "neutral" | "ink"; at?: number }) {
  const host = useRef<HTMLSpanElement | null>(null);
  useEffect(() => {
    const el = host.current, canvas = el?.firstElementChild as HTMLCanvasElement | null;
    if (!el || !canvas) return;
    const quiet = track !== "plain", n = Number(el.dataset.segments);
    let t = 0;
    const paint = () => { t++; const level = quiet ? 0 : Math.max(0, at + Math.sin(t / 3) * 0.25 + Math.sin(t / 1.3) * 0.1); paintMeter(canvas, n, Math.round(level * n), quiet ? 0 : Math.min(n, Math.round((at + 0.3) * n)), document.documentElement.dataset.theme ?? ""); };
    paint();
    if (quiet || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const timer = setInterval(paint, 100);
    return () => clearInterval(timer);
  }, [track, at]);
  return <LevelMeter ref={host} track={track} tone={tone} />;
}
function Countdown() {
  const [left, setLeft] = useState(20);
  useEffect(() => { const timer = setInterval(() => setLeft(s => (s <= 0 ? 20 : s - 1)), 1000); return () => clearInterval(timer); }, []);
  return <ProgressRing value={left} max={20} size="lg" label="s to connect" readout={left} hand={(20 - left) / 60} aria-valuetext={`${left} seconds to connect`} />;
}
function Source({ compact = false }: { compact?: boolean }) { return <MachineLine compact={compact} when="yesterday 11:33">Arctic, from 26 transcript turns; not yet reviewed</MachineLine>; }

/** The library leaves dismissal to the caller, so the caller places focus too: on the control that
 * brings the notice back once it is dismissed, and on the notice when it returns, never on the page body. */
function DismissExample({ banner = false }: { banner?: boolean }) {
  const [visible, setVisible] = useState(true);
  const moved = useRef(false);
  const notice = useRef<HTMLDivElement>(null);
  const restore = useRef<HTMLButtonElement>(null);
  useEffect(() => { if (moved.current) (visible ? notice.current : restore.current)?.focus(); }, [visible]);
  const show = (next: boolean) => { moved.current = true; setVisible(next); };
  const Component = banner ? Banner : Alert;
  return visible ? <Component ref={notice} tone="info" title={banner ? undefined : "AI is off on this instance"} onDismiss={() => show(false)} action={<Link href="#/forms">Instance settings</Link>}>{banner ? "AI is off on this instance. Whoever runs it can turn it on." : "Whoever runs it can turn it on in instance settings."}</Component> : <Button ref={restore} size="sm" onClick={() => show(true)}>Show the notice again</Button>;
}

function RetryExample() {
  const [recovered, setRecovered] = useState(false);
  return recovered ? <Alert tone="success" title="Meeting loaded" action={<Button size="sm" onClick={() => setRecovered(false)}>Show error again</Button>}>The meeting is ready to read.</Alert> : <RouteError title="Meeting unavailable" hint="We could not load this meeting. Try again, or return to the meeting list." error={{ digest: "arctic-8f24c9" }} reset={() => setRecovered(true)} links={[{ href: "#/feedback-kit", label: "All meetings" }]} />;
}

function NavigationExample() {
  const [active, setActive] = useState(false);
  return <div style={{ display: "grid", gap: 12 }}>
    <NavProgress active={active} label="Loading meetings" />
    <Button size="sm" onClick={() => setActive(value => !value)} aria-pressed={active}>{active ? "Finish navigation" : "Start navigation"}</Button>
    <span className="fx-hint">{active ? "Loading bar is visible across the top of the viewport." : "Start to see the loading bar. Finish to clear it."}</span>
  </div>;
}

function UploadExample() {
  const [value, setValue] = useState(1);
  return <div style={{ display: "grid", gap: 16 }}>
    <Progress value={value} max={4} label="Recordings uploaded" showValue aria-valuetext={`${value} of 4 recordings`} tone={value === 4 ? "success" : "accent"} />
    <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}><Button size="sm" disabled={value === 4} onClick={() => setValue(n => n + 1)}>Upload next recording</Button><Button size="sm" onClick={() => setValue(0)}>Reset uploads</Button></div>
  </div>;
}

function MeetingSummary() {
  const [done, setDone] = useState(false);
  const [showSource, setShowSource] = useState(false);
  return <div style={{ display: "grid", gap: 20 }}>
    <Insight title="TL;DR" icon={<Icon name="info" />} facts={[
      { icon: <Icon name="calendar" />, value: "3 Nov", label: "Redline to Dana" },
      { icon: <Icon name="calendar" />, value: "12 Nov", label: "Halcyon board meets" },
      { icon: <Icon name="check" />, value: "November", label: "Renewal signed by end of" },
    ]} provenance={<Source />} action={<Button size="sm" variant="ghost" onClick={() => setShowSource(v => !v)}>{showSource ? "Hide transcript excerpt" : "Show transcript excerpt"}<Icon name="arrow-right" /></Button>}>
      Halcyon is ready to move to per-site pricing, about 162k a year, down from 180k, if the contract guarantees UK hosting and a two week onboarding for new sites. Redline due to Dana by 3 November so the renewal can be signed before the end of November.
    </Insight>
    {showSource && <Alert title="From the transcript" icon={<Icon name="clock" />}>Dana, 11:18: “We can take this to the board on the twelfth if the redline is with us by the third.”</Alert>}
    <div style={{ display: "flex", gap: 20, flexWrap: "wrap", alignItems: "center" }}>
      <div style={{ flex: "1 1 260px" }}><Progress value={done ? 2 : 1} max={4} tone="success" label="Action items completed" showValue aria-valuetext={done ? "2 of 4 done" : "1 of 4 done"} /></div>
      <Count value={done ? 2 : 3} aria-label={done ? "2 open action items" : "3 open action items"} />
    </div>
    <Alert tone={done ? "success" : "plain"} title={done ? "Redline sent" : "Next step"} icon={<Icon name={done ? "check-circle" : "arrow-right"} />} action={<Button size="sm" onClick={() => setDone(value => !value)}>{done ? "Mark as still open" : "Mark redline as sent"}</Button>}>
      {done ? "The redline is with Dana. The board meeting is on 12 November." : "Send the redline to Dana by 3 November, copying Raj on the onboarding terms."}
    </Alert>
  </div>;
}

/** A save that reports in place: one toast, its words rewritten from "Saving" to "Saved". */
function SaveInPlace() {
  return <Button onClick={() => {
    toast("Saving the redline…", { id: "redline" });
    window.setTimeout(() => toast("Redline saved.", { id: "redline", tone: "success" }), 1200);
  }}>Save the redline</Button>;
}

export function FeedbackKitPage() {
  return <Page title="Feedback" lede="Notices, machine conclusions and honest measurements. Each speaks in the worn product's roles; status always has words as well as colour.">
    <InUse>
      <Section title="Q4 pricing review with Halcyon Health" lede="A meeting summary with its source, dates, open actions and a next step, ready to share with Halcyon Health."><Specimen wide caption="Arctic meeting summary"><MeetingSummary /></Specimen></Section>
      <Section title="Customer experience survey Q3" lede="A quantity with its scale and a notice with a useful next action, drawn from Pampas results."><Specimen wide caption="Survey results"><div style={{ display: "grid", gap: 24 }}>
        <Meter value={132} max={161} low={80} high={128} optimum={161} label="Completion rate" aria-valuetext="82%, 132 of 161 who started" />
        <Meter value={323} min={92} max={504} range={[202, 412]} tick={323} tone="accent" label="Response duration" aria-valuetext="Median 5m 23s; middle half 3m 22s to 6m 52s" />
        <Alert title="No written summary on this instance" action={<Link href="#/forms">Instance settings</Link>}>AI is off on this instance. Whoever runs it can turn it on. Until then, this page shows what the answers count.</Alert>
      </div></Specimen></Section>
    </InUse>
    <Section title="Alert" lede="A notice beside the task it concerns: a form result, a warning or a missing step. Only an urgent refusal interrupts a screen reader; a red tone alone does not.">
      <Grid>
        {tones.map(tone => <Specimen key={tone} caption={tone}><Alert tone={tone} title={messages[tone].title} action={tone === "danger" ? <Link href="#/forms">Download recording</Link> : undefined}>{messages[tone].body}</Alert></Specimen>)}
        {sizes.map(size => <Specimen key={size} caption={`Size: ${size}`}><Alert size={size} tone="info" title="Signing link sent">Marcus can now review the document.</Alert></Specimen>)}
        <Specimen caption="Dismiss and restore, focus kept"><DismissExample /></Specimen>
        <Specimen caption="Urgent form refusal, action link"><Alert tone="danger" live="assertive" title="Sign in again" action={<Link href="#/forms">Sign in to save</Link>}>Your draft is still here. Sign in before saving your changes.</Alert></Specimen>
        <Specimen caption="Body only, no icon"><Alert icon={null}>Your response has been restored.</Alert></Specimen>
        <Specimen caption="Focus on the form result"><Force state="focus" target=".fx-alert"><Alert tone="danger" title="Changes could not be saved">Check your connection, then try saving again.</Alert></Force></Specimen>
        {["hover", "focus", "pressed"].map(state => <Specimen key={state} caption={`Dismiss: ${state}`}><Force state={state} target=".fx-notice-dismiss"><Alert title="New calendar connected" onDismiss={() => {}}>Meetings will appear after the next sync.</Alert></Force></Specimen>)}
        <Specimen caption="Disabled action"><Alert title="Restoring response" action={<Button size="sm" loading loadingLabel="Restoring response">Restore response</Button>}>This response will return to the summary.</Alert></Specimen>
        <Specimen caption="Narrow, long text and actions"><div style={narrow}><Alert tone="warning" title="The Northwind customer experience survey needs attention" onDismiss={() => {}} action={<><Button size="sm">Review unanswered questions</Button><Link href="#/forms">Edit the survey</Link></>}>Some respondents stopped on the page about their experience. Review the questions before sending the next invitation.</Alert></div></Specimen>
      </Grid>
    </Section>
    <Section title="Banner" lede="A notice under the top bar, with an action and optional dismissal. The caller owns whether it stays dismissed.">
      <Grid>{tones.map(tone => <Specimen key={tone} wide caption={tone}><Banner tone={tone} action={<Link href="#/forms">Instance settings</Link>}>{messages[tone].body}</Banner></Specimen>)}
        <Specimen wide caption="Dismiss and restore, focus kept"><DismissExample banner /></Specimen>
        {["hover", "focus", "pressed"].map(state => <Specimen key={state} caption={`Dismiss: ${state}`}><Force state={state} target=".fx-notice-dismiss"><Banner tone="info" onDismiss={() => {}}>AI is off on this instance.</Banner></Force></Specimen>)}
        <Specimen caption="Narrow"><div style={narrow}><Banner tone="warning" onDismiss={() => {}} action={<Link href="#/forms">Reconnect calendar</Link>}>Calendar sync has stopped. Reconnect to bring upcoming meetings up to date.</Banner></div></Specimen>
      </Grid>
    </Section>
    <Section title="PlaygroundNote" lede="The standing note on the Foxden playground: you are in your own sandbox, and what it keeps. A calm card with a quiet label, never a warning; it never changes, so it is a note and not a live region. Collapsed to a rail's icon column it is one icon named by the whole sentence.">
      <Grid>
        <Specimen caption="In a page or a panel"><div style={narrow}><PlaygroundNote detail="Notetakers leave a call after 45 minutes.">Your own sandbox, filled with sample data. It clears after 14 days.</PlaygroundNote></div></Specimen>
        <Specimen caption="With the link to the other apps"><div style={narrow}><PlaygroundNote href="#/feedback-kit" detail="You can only send documents to yourself.">Your own sandbox, filled with sample data. It clears after 14 days.</PlaygroundNote></div></Specimen>
        <Specimen caption="In the rail's foot, as Arctic and Corsac draw it"><aside className="fx-rail" aria-label="Rail" style={{ position: "static", width: 248, height: "auto", padding: 12, boxSizing: "border-box" }}><PlaygroundNote href="#/feedback-kit" detail="Notetakers leave a call after 45 minutes.">Your own sandbox, filled with sample data. It clears after 14 days.</PlaygroundNote></aside></Specimen>
        <Specimen caption="Compact, in a collapsed rail"><aside className="fx-rail" aria-label="Collapsed rail" style={{ position: "static", width: 72, height: "auto", padding: 20, boxSizing: "border-box" }}><PlaygroundNote compact name="Your own sandbox, filled with sample data. It clears after 14 days. Notetakers leave a call after 45 minutes." /></aside></Specimen>
      </Grid>
    </Section>
    <Section title="Insight" lede="A conclusion the machine drew, with the facts behind it and where it came from. Use it for a summary or a recommendation a person should check.">
      <Grid>
        <Specimen wide caption="Block with facts"><Insight title="Summary" facts={[{ value: "26", label: "Transcript turns" }, { value: "3", label: "Open actions" }]} provenance={<Source />} action={<Link href="#/machine" standalone>Read the source</Link>}>Halcyon is ready to renew once the hosting and onboarding terms are agreed.</Insight></Specimen>
        <Specimen wide caption="Inline pipeline calculation"><Insight variant="inline" title="Two thirds of the weighted pipeline sits in Proposal and Negotiation" provenance={<MachineLine by="Computed" when="11:42">From 22 open deals; not a forecast</MachineLine>} action={<Link href="#/figures" standalone>Show those deals</Link>} /></Specimen>
        <Specimen wide caption="Call summary, without a heading"><Insight provenance={<MachineLine by="Machine summarised" when="today 11:29">Cape, from the recording; not yet reviewed</MachineLine>}>Marcus Webb's order NW-48177 was held at the Daventry hub after a sorting delay. Priya confirmed the courier ticket and moved delivery to Friday.</Insight></Specimen>
        {["hover", "focus", "pressed"].map(state => <Specimen key={state} caption={`Source action: ${state}`}><Force state={state}><Insight title="Ready to renew" provenance={<Source />} action={<Link href="#/machine">Read the transcript</Link>}>Review the hosting terms before sending the redline.</Insight></Force></Specimen>)}
        <Specimen caption="Agent conclusion"><Insight title="Culpeo agent" facts={[{ value: "8", label: "Conversations resolved" }, { value: "2", label: "Handed to a person" }]} provenance={<MachineLine by="Culpeo agent" when="today 10:19">From today's conversations</MachineLine>} action={<Link href="#/people">Review handoffs</Link>}>Two visitors need a person to check their account access.</Insight></Specimen>
        <Specimen caption="Narrow, many facts and a long source"><div style={narrow}><Insight variant="inline" title="The renewal depends on hosting and onboarding terms" facts={[{ value: "162k", label: "Annual price" }, { value: "3 Nov", label: "Redline due" }, { value: "12 Nov", label: "Board meeting" }]} provenance={<Source compact />} action={<Link href="#/machine">Review the full meeting transcript</Link>}>Confirm the terms before sending the contract.</Insight></div></Specimen>
      </Grid>
    </Section>
    <Section title="NotificationBell" lede="The suite's one bell: the trigger named with its unread count, the badge, the popover, the panel and the settings modal. Hand it where to poll, or a feed you already hold (rows, unread, failed, load, markRead, clear), how a row reads and where an opened row goes; the row is marked read and the popover closed first. It lives in the sidebar only (ProductRail's bell: the rail head and the phone bar, where below 600px its panel is a full-width sheet), and every mounted bell adds Notifications, Notification settings and Mark all notifications as read to the command palette.">
      <Specimen caption="Over a feed of two rows, one unread"><Preview of="Notifications/NotificationBell" /></Specimen>
    </Section>
    <Section title="Toaster" lede="A short report on something the user just did, at the edge of the screen, from toast() anywhere below the app's one Toaster. A toast with an action, such as Undo, waits until it is answered or dismissed. F8 takes the keyboard to the newest toast, Escape dismisses it, and focus goes to the next toast or back where it was.">
      <Grid>
        <Specimen caption="Success: the check draws itself in"><Button onClick={() => toast("Halcyon Health moved to Negotiation.", { tone: "success" })}>Move the deal</Button></Specimen>
        <Specimen caption="Undo: waits for an answer"><Button onClick={() => toast("Conversation resolved.", { tone: "success", action: { label: "Undo", onClick: () => toast("Conversation reopened.") } })}>Resolve the conversation</Button></Specimen>
        <Specimen caption="Rewritten in place, and announced"><SaveInPlace /></Specimen>
        <Specimen caption="Error, with the reason"><Button onClick={() => toast("Could not send the reminder.", { tone: "danger", description: "Marcus Ellery's address bounced. Check it and try again." })}>Send a reminder</Button></Specimen>
      </Grid>
    </Section>
    <Section title="Progress" lede="How far a task has got, such as an upload or a signing order. When the total is unknown it says what is known, never a percentage.">
      <Grid>
        {measures.map(tone => <Specimen key={tone} caption={tone}><Progress value={62} label="Responses processed" tone={tone} showValue /></Specimen>)}
        {[0, 100].map(value => <Specimen key={value} caption={value === 0 ? "Not started" : "Complete"}><Progress value={value} label="Transcript prepared" showValue /></Specimen>)}
        <Specimen caption="Small"><Progress value={1} max={4} label="Action items completed" size="sm" showValue aria-valuetext="1 of 4 done" /></Specimen>
        <Specimen caption="No total yet"><Progress value={8} max={0} label="Recordings queued" showValue /></Specimen>
        <Specimen caption="Indeterminate"><Progress label="Preparing transcript" indeterminate showValue /></Specimen>
        <Specimen caption="Indeterminate, small"><Progress label="Loading responses" indeterminate size="sm" /></Specimen>
        <Specimen caption="Working example"><UploadExample /></Specimen>
        <Specimen caption="Narrow label"><div style={narrow}><Progress value={72} label="Customer experience survey responses processed across all four pages" showValue /></div></Specimen>
      </Grid>
    </Section>
    <Section title="ProgressRing" lede="Progress as a ring, for a tile or a card where a bar has no room. The small ring keeps its value for screen readers; larger rings print it in the centre.">
      <Grid>{(["sm", "default", "lg"] as const).map(size => <Specimen key={size} caption={`Size: ${size}`}><ProgressRing value={3} max={4} size={size} label="Documents signed" /></Specimen>)}
        {[0, 100].map(value => <Specimen key={value} caption={value === 0 ? "Not started" : "Complete"}><ProgressRing value={value} label="Upload progress" /></Specimen>)}
        <Specimen caption="Empty maximum"><ProgressRing value={0} max={0} label="No documents to sign" /></Specimen>
        <Specimen caption="Long label"><div style={narrow}><ProgressRing value={132} max={161} size="lg" label="Customer experience survey responses completed" /></div></Specimen>
      </Grid>
    </Section>
    <Section title="A ring that counts down" lede="The same ring draining as time runs out, such as a call that must connect within 20 seconds or a caller's hour on hold. The centre prints the time left; a seconds hand steps once a second on the caller's own clock, so nothing animates for the length of a long hold.">
      <Grid>
        <Specimen caption="Counting down"><Countdown /></Specimen>
        <Specimen caption="An hour's hold, 12 minutes in"><ProgressRing value={2880} max={3600} size="lg" label="on hold" readout="12:00" hand={0} aria-valuetext="48 minutes until the caller goes back to the queue" /></Specimen>
        <Specimen caption="Nearly out"><ProgressRing value={2} max={20} label="s to connect" readout={2} /></Specimen>
      </Grid>
    </Section>
    <Section title="LevelMeter" lede="A live sound level, such as a caller and an agent on a call or a microphone before a meeting. It is painted off the main thread, so it can move ten times a second without re-rendering the page. It is hidden from screen readers: the word beside it says the state, and the track says what the level cannot.">
      <Grid>
        <Specimen caption="Talking, neutral" wide><LiveLevel /></Specimen>
        <Specimen caption="Talking, ink" wide><LiveLevel tone="ink" at={0.4} /></Specimen>
        <Specimen caption="Muted: the viewer can open it again"><LiveLevel track="danger" /></Specimen>
        <Specimen caption="Parked on hold"><LiveLevel track="still" /></Specimen>
        <Specimen caption="Connecting, or held for someone else"><LiveLevel track="hatched" /></Specimen>
        <Specimen caption="No sound"><LiveLevel track="hairline" /></Specimen>
        <Specimen caption="Waiting for an answer"><LiveLevel track="dotted" /></Specimen>
        <Specimen caption="Eighteen segments in a 180px frame"><div style={{ width: "100%", maxWidth: 180 }}><LevelMeter segments={18} /></div></Specimen>
      </Grid>
    </Section>
    <Section title="Count" lede="A small number beside a label, such as unread replies or open tasks. Red means there is something to act on now.">
      <Grid>{[0, 3, 99, 120].map(value => <Specimen key={value} caption={`Count ${value}, cap 99`}><Count value={value} max={99} /></Specimen>)}<Specimen caption="Urgent"><Count value={3} tone="urgent" aria-label="3 conversations need a reply" /></Specimen><Specimen caption="Uncapped"><Count value={12480} /></Specimen></Grid>
    </Section>
    <Section title="Badge" lede="A count or a dot on an icon or a face, such as unread messages. It has its own accessible name, so a capped 99+ can still announce 120.">
      <Grid>
        <Specimen caption="Count on an action"><Badge value={3} label="3 unread"><IconButton aria-label="Notifications"><Icon name="info" /></IconButton></Badge></Specimen>
        <Specimen caption="Capped"><Badge value={120} max={99} label="120 unread"><IconButton aria-label="Notifications"><Icon name="info" /></IconButton></Badge></Specimen>
        <Specimen caption="Dot on a face"><Badge dot label="Reply needed"><Avatar name="Priya Raman" /></Badge></Specimen>
        <Specimen caption="Neutral dot"><Badge dot tone="plain" label="New activity"><IconButton aria-label="Activity"><Icon name="clock" /></IconButton></Badge></Specimen>
        {["hover", "focus", "pressed"].map(state => <Specimen key={state} caption={state}><Force state={state}><Badge value={3} label="3 unread"><IconButton aria-label="Notifications"><Icon name="info" /></IconButton></Badge></Force></Specimen>)}
        <Specimen caption="Disabled action"><Badge value={3} label="3 unread"><IconButton aria-label="Notifications" disabled><Icon name="info" /></IconButton></Badge></Specimen>
      </Grid>
    </Section>
    <Section title="Meter" lede="A measured quantity on its scale, such as a completion rate against its target. Its thresholds work like the native meter, and a target mark is grey, never ink.">
      <Grid>
        {[20, 60, 90].map(value => <Specimen key={value} caption={value === 20 ? "Within target" : value === 60 ? "Needs attention" : "Act now"}><Meter value={value} low={40} high={80} optimum={20} label="Storage used (%)" /></Specimen>)}
        <Specimen caption="Higher is better"><Meter value={82} low={50} high={80} optimum={100} label="Completion rate (%)" /></Specimen>
        <Specimen caption="Middle is best"><Meter value={45} low={30} high={70} optimum={50} label="Caller speaking time (%)" /></Specimen>
        {measures.map(tone => <Specimen key={tone} caption={`Explicit tone: ${tone}`}><Meter value={62} label="Responses reviewed" tone={tone} /></Specimen>)}
        <Specimen caption="Middle half and median"><Meter value={323} min={92} max={504} tone="accent" range={[202, 412]} tick={323} label="Response duration" aria-valuetext="Median 5m 23s; middle half 3m 22s to 6m 52s; fastest 1m 32s, slowest 8m 24s" /></Specimen>
        <Specimen caption="Inline in a row"><div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 12 }}><span>Recording length</span><Meter value={374} max={600} tone="accent" inline label="Recording length" aria-valuetext="6 minutes 14 seconds" /><span>6m 14s</span></div></Specimen>
        <Specimen caption="A person's hue: each speaker's talk time"><div style={{ display: "grid", gap: 8 }}>{([["Dana Whitfield", "bronze", 80], ["Priya Raman", "jade", 77], ["Tom Okafor", "azure", 53]] as const).map(([name, hue, seconds]) => <span key={name} style={{ display: "flex", alignItems: "center", gap: 8 }}><Meter value={seconds} max={80} hue={hue} inline label={`${name}'s talk time`} aria-valuetext={`${seconds} seconds`} />{name}</span>)}</div></Specimen>
        <Specimen caption="Empty scale"><Meter value={0} max={0} label="No recordings yet" /></Specimen>
        <Specimen caption="Range and tick clamp to the scale"><Meter value={120} max={100} range={[-10, 120]} tick={140} label="Responses reviewed" /></Specimen>
        <Specimen caption="Narrow label"><div style={narrow}><Meter value={82} low={50} high={80} optimum={100} label="Customer experience survey completion rate across all four pages" /></div></Specimen>
      </Grid>
    </Section>
    <Section title="RouteError" lede="The screen people see when a page fails to load, with a way to try again and a way out. It shows a safe support reference, never the error itself.">
      <Grid><Specimen wide caption="Working retry"><RetryExample /></Specimen>
        <Specimen caption="Narrow, without a digest"><div style={narrow}><RouteError title="Customer experience survey unavailable" hint="We could not load the responses. Try again, or return to your forms." reset={() => {}} links={[{ href: "#/feedback-kit", label: "All forms" }]} /></div></Specimen>
        {["hover", "focus", "pressed"].map(state => <Specimen key={state} caption={`Retry: ${state}`}><Force state={state} target=".fx-route-actions button"><RouteError title="Unable to load" hint="Try loading the meeting again." reset={() => {}} /></Force></Specimen>)}
      </Grid>
    </Section>
    <Section title="NotFound" lede="The screen for a page that does not exist or has moved, with at least one link back to somewhere useful.">
      <Grid><Specimen wide caption="Record not found"><NotFound title="Document not found" hint="This document may have been removed. Return to your documents to find another copy." links={[{ href: "#/feedback-kit", label: "All documents" }, { href: "#/help", label: "Get help" }]} /></Specimen>
        {["hover", "focus", "pressed"].map(state => <Specimen key={state} caption={`Way back: ${state}`}><Force state={state} target=".fx-route-actions a"><NotFound title="Document not found" hint="Return to your documents to find another copy." links={[{ href: "#/feedback-kit", label: "All documents" }]} /></Force></Specimen>)}
        <Specimen caption="Narrow"><div style={narrow}><NotFound title="Meeting not found" hint="This meeting is no longer available. Return to the calendar to find your next meeting." links={[{ href: "#/feedback-kit", label: "Back to calendar" }]} /></div></Specimen>
      </Grid>
    </Section>
    <Section title="NoAccess" lede="The screen for a page that exists but is not this viewer's to open. A lock instead of the fox, because nothing is missing or broken: it says who the page is for, who to ask, and gives a way back.">
      <Grid><Specimen wide caption="Admin page, member viewer"><NoAccess title="This page is for admins" hint={<>It changes how the product works for everyone, so only an admin can open it. Ask an admin: <a className="fx-link" href="#/feedback-kit">Ada Admin</a> or <a className="fx-link" href="#/feedback-kit">Grace Hopper</a>.</>} links={[{ href: "#/feedback-kit", label: "Back to documents" }, { href: "#/help", label: "How sharing works" }]} /></Specimen>
        <Specimen caption="Narrow"><div style={narrow}><NoAccess title="This page is for admins" hint="Only an admin can open it." links={[{ href: "#/feedback-kit", label: "Back to documents" }]} /></div></Specimen>
      </Grid>
    </Section>
    <Section title="ReadOnlyNote" lede="A setting or record the viewer can see but not change. A lock and Read only, then one line on why and who can change it, with a link when the viewer can go there. Never a disabled field, which reads as a fault.">
      <Grid><Specimen caption="Set by configuration"><ReadOnlyNote>Set by this instance's configuration, not here. Whoever runs Corsac changes it there.</ReadOnlyNote></Specimen>
        <Specimen caption="Managed elsewhere, with a link"><ReadOnlyNote title="Managed in Codefox Admin">People and their roles are managed in Codefox Admin. <a href="#/feedback-kit">Open Codefox Admin</a></ReadOnlyNote></Specimen>
        <Specimen caption="Owner only"><ReadOnlyNote title="Share with admins only">Admins can open this. Only the document's owner, Ada Admin, can change who can see it.</ReadOnlyNote></Specimen>
      </Grid>
    </Section>
    <Section title="NavProgress" lede="A thin bar at the top of the window while the next page loads. The router starts and stops it, and it stays still under reduced motion."><Specimen caption="Start and finish"><NavigationExample /></Specimen></Section>
    <Section title="RouteProgress" lede="Renders NavProgress and decides when it runs. Mounted once in a shell it starts the bar on the click of any link inside the app that goes somewhere new, and stops it when the address changes, so a page that takes a moment reads as working. It gives up after ten seconds."><Specimen caption="Nothing until a link is pressed"><Preview of="RouteProgress/RouteProgress" /></Specimen></Section>
    <Section title="AutoRefresh" lede="Renders nothing itself. Mounted on a server page it runs that page again every few seconds while it is active and the tab is on screen, so a page that shows what is happening now (a send in progress, a reading underway) stays true without a reload. Here the router is a stub, so the specimen stays still."><Specimen caption="Nothing to see, on purpose"><Preview of="AutoRefresh/AutoRefresh" /></Specimen></Section>
    <Section title="Skeleton and Loading" lede="Skeleton is a grey bar for content still loading, hidden from screen readers. Loading announces the wait once, then draws whatever shape it holds.">
      <div className="sr-grid">
        <Specimen caption="Skeleton"><Preview of="Skeleton/Skeleton" /></Specimen>
        <Specimen caption="SkeletonText"><Preview of="Skeleton/SkeletonText" /></Specimen>
        <Specimen caption="Loading, announced once"><Preview of="Skeleton/Loading" /></Specimen>
      </div>
    </Section>
    <Section title="Page skeletons" lede="The shapes of a page's parts while it loads: a header, a filter bar, a table, tiles, a card and a board, and whole list and detail pages built from them, so the page keeps its layout when the content arrives.">
      <div className="sr-grid">
        <Specimen caption="SkeletonHeader"><Preview of="Skeleton/SkeletonHeader" /></Specimen>
        <Specimen caption="SkeletonFilterBar"><Preview of="Skeleton/SkeletonFilterBar" /></Specimen>
        <Specimen caption="SkeletonTiles"><Preview of="Skeleton/SkeletonTiles" /></Specimen>
        <Specimen caption="SkeletonCard"><Preview of="Skeleton/SkeletonCard" /></Specimen>
      </div>
      <Specimen wide caption="SkeletonTable"><Preview of="Skeleton/SkeletonTable" /></Specimen>
      <Specimen wide caption="SkeletonBoard"><Preview of="Skeleton/SkeletonBoard" /></Specimen>
      <Specimen wide caption="SkeletonListPage"><Preview of="Skeleton/SkeletonListPage" /></Specimen>
      <Specimen wide caption="SkeletonDetailPage"><Preview of="Skeleton/SkeletonDetailPage" /></Specimen>
    </Section>
    <Section title="NotificationPanel" lede="The bell's panel for an in-app feed: faces with a kind badge, day headings, All and Unread tabs, Mark all read, per-row read and clear, and arrow keys. It is the body only: a polled feed takes NotificationBell, which brings the popover, trigger and fetch. Opening the panel marks nothing read: a row is read when it is opened or ticked.">
      <div className="sr-grid">
        <Specimen caption="One unread row"><Preview of="Notifications/NotificationPanel" /></Specimen>
        <Specimen caption="NotificationBadge on the bell"><Preview of="Notifications/NotificationBadge" /></Specimen>
      </div>
    </Section>
    <Section title="Toaster" lede="Where toasts appear. Mount one Toaster per app, at the layout that outlives whatever posts to it: a second one draws every toast twice. Post with toast() or toastError().">
      <Specimen caption="This showroom mounts one Toaster"><Button onClick={() => toast("Mutual NDA sent to Marcus Ellery", { tone: "success" })}>Send Mutual NDA</Button></Specimen>
    </Section>
  </Page>;
}
