import { useState } from "react";
import { FirstThing, type FirstThingItem } from "@brand/react/FirstThing";
import { JobTimeline, type JobTimelineJob } from "@brand/react/JobTimeline";
import { LinkSentence } from "@brand/react/LinkSentence";
import { PeoplePlaces } from "@brand/react/PeoplePlaces";
import { Button } from "@brand/react/controls";
import { toast } from "@brand/react/toast-store";
import { Specimen } from "../kit";

/** Larkmoor's believable content for the home parts, drawn once and used by the pages that show them. */

// Stand-ins for pages and emails, drawn as shapes so the showroom needs no picture files.
const drawing = (body: string) => `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300" viewBox="0 0 400 300" font-family="sans-serif"><rect width="400" height="300" fill="#fbfaf7"/>${body}</svg>`)}`;
const racks = (x: number, y: number) => [0, 1, 2, 3].map(i => `<g transform="translate(${x + i * 92} ${y})"><path d="M0 0v100M76 0v100" stroke="#33507a" stroke-width="5"/><path d="M0 48h76M0 96h76" stroke="#c4671f" stroke-width="5"/><rect x="10" y="${18 + (i % 2) * 6}" width="26" height="${27 - (i % 2) * 6}" fill="#b98a54"/><rect x="42" y="66" width="24" height="27" fill="#d3a973"/></g>`).join("");
const head = `<rect width="400" height="34" fill="#1d2b45"/><text x="16" y="22" fill="#fff" font-size="13">Larkmoor Supply Co.</text>`;
const PAGE_A = drawing(`${head}<rect y="34" width="400" height="86" fill="#1d2b45"/><text x="16" y="86" fill="#fff" font-size="26" font-weight="700">See it standing</text>${[16, 144, 272].map(x => `<rect x="${x}" y="140" width="112" height="90" fill="#dde4ee"/><rect x="${x}" y="244" width="96" height="8" fill="#b9c1ce"/><rect x="${x}" y="260" width="66" height="8" fill="#b9c1ce"/>`).join("")}`);
const PAGE_B = drawing(`${head}<rect y="34" width="400" height="152" fill="#dde4ee"/>${racks(20, 60)}<text x="16" y="224" fill="#1d2b45" font-size="24" font-weight="700">Walk the aisles</text><rect x="16" y="240" width="300" height="8" fill="#b9c1ce"/><rect x="16" y="260" width="110" height="26" fill="#c4671f"/>`);
const EMAIL = drawing(`${head}<rect y="34" width="400" height="120" fill="#dde4ee"/>${racks(20, 44)}<text x="16" y="190" fill="#1d2b45" font-size="22" font-weight="700">Six seats left</text>${[208, 224, 240].map((y, i) => `<rect x="16" y="${y}" width="${340 - i * 40}" height="8" fill="#b9c1ce"/>`).join("")}<rect x="16" y="262" width="130" height="24" fill="none" stroke="#1d2b45" stroke-width="2"/>`);
const hills = (sky: string, hill: string) => `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="64" height="64" fill="${sky}"/><circle cx="44" cy="20" r="8" fill="#f4d37a"/><path d="M0 44q18-18 34 0t30-4v24H0z" fill="${hill}"/></svg>`)}`;

const picture = (src: string) => <img src={src} alt="" />;

const QUEUE: FirstThingItem[] = [
  {
    id: "page", who: { name: "Nina Hale", hue: "jade" }, title: "Choose the open day page", text: "Two versions. I prefer B: people can see the racking.", meta: "on Friday, for the open day on 19 March",
    choices: [{ value: "a", label: "Version A", shows: "a dark heading over three boxes", picture: picture(PAGE_A) }, { value: "b", label: "Version B", shows: "a photo of the racking over the heading", picture: picture(PAGE_B) }],
    action: { label: "Publish this page" }, others: [{ label: "Ask Nina for a change" }],
  },
  {
    id: "enquiry", who: { name: "Elena Voss", hue: "bronze" }, title: "Can someone call me about 120 pallet positions?", meta: "Tessaly Clinics, at 08:55, is waiting for an answer",
    text: "We are taking over the unit next to ours on the first of March and need about 120 pallet positions in it, most of them for cartons on standard pallets.\n\nThe floor was laid in 2019 and I have the slab report if that helps. There is one column line down the middle, and the roller door is on the short side.\n\nTwo things matter to us. The first is that the aisles take our reach truck, which needs 2.9 metres. The second is that nothing is drilled before the landlord has seen a drawing.\n\nI am on the floor until ten and free after that. If Thursday suits better, the afternoon is open.",
    action: { label: "Hand to sales" }, others: [{ label: "Send a booking link" }, { label: "Reply" }],
  },
  {
    id: "reminder", who: { name: "Priya Nand", hue: "azure" }, title: "Send the open day reminder", text: "To everyone invited who has not signed up, today at 14:00.", meta: "this morning",
    picture: picture(EMAIL), action: { label: "Send to 186 people" }, others: [{ label: "Send me a test" }],
  },
];

const DONE = ["Page published.", "Handed to sales.", "Reminder set for 14:00."];

/** Three things to get through: each is finished in place, hands over to the next, and can be undone. */
export function FirstThingQueue() {
  const [at, setAt] = useState(0);
  const [choice, setChoice] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  const left = QUEUE.length - at;
  const item = QUEUE[at];
  const finish = () => {
    setBusy(true);
    setTimeout(() => { setBusy(false); setDone(DONE[at]!); setAt(at + 1); }, 500);
  };
  return <div className="sr-stack">
    <FirstThing
      heading={left === 0 ? "All done for now" : left === 1 ? "1 thing needs you" : `${left} things need you`}
      item={item ? { ...item, action: { ...item.action, onPress: finish }, others: item.others } : null}
      choice={choice} onChoice={setChoice} busy={busy}
      done={done == null ? null : { words: done, onUndo: () => { setDone(null); setAt(at - 1); } }}
    />
    {at > 0 && <Button size="sm" variant="ghost" onClick={() => { setAt(0); setDone(null); setChoice(undefined); }}>Start the three again</Button>}
  </div>;
}

export function FirstThingStates() {
  return <>
    <Specimen caption="Loading" wide><FirstThing heading="Needs you" loading item={null} /></Specimen>
    <Specimen caption="Nothing needs you, after the last thing was done" wide><FirstThing heading="Needs you" item={null} done={{ words: "Reminder set for 14:00.", onUndo: () => toast("The reminder is a draft again.") }} /></Specimen>
    <Specimen caption="The action failed: the item stays and says what is still true" wide><FirstThing heading="1 thing needs you" item={QUEUE[2]!} error="It did not send. Nobody got it, and the reminder is still a draft." /></Specimen>
    <Specimen caption="The action is running" wide><FirstThing heading="1 thing needs you" item={{ ...QUEUE[2]!, id: "busy", picture: undefined }} busy /></Specimen>
  </>;
}

type Answers = { often: string; who: string | null; when: string; from: string };

function Options({ options, value, onPick }: { options: readonly string[]; value: string | null; onPick: (value: string) => void }) {
  return <div style={{ display: "grid", gap: 4 }}>
    {options.map(option => <Button key={option} variant={option === value ? "secondary" : "ghost"} aria-pressed={option === value} style={{ justifyContent: "flex-start" }} onClick={() => onPick(option)}>{option}</Button>)}
  </div>;
}

const COUNTS: Record<string, number> = { "everyone on Newsletter": 279, "everyone invited who has not signed up": 186, "people who came last year": 41 };

/** The whole send as one sentence; the button under it carries the number the answers give. */
export function SendSentence({ unanswered = false, size = "lede" }: { unanswered?: boolean; size?: "body" | "lede" }) {
  const [answers, setAnswers] = useState<Answers>({ often: "once", who: unanswered ? null : "everyone on Newsletter", when: "on Thursday at 10:00", from: "Larkmoor Supply Co." });
  const part = (key: keyof Answers, name: string, options: readonly string[], empty = "") => ({
    name,
    words: answers[key] ?? empty,
    needsAnswer: answers[key] == null,
    picker: (close: () => void) => <Options options={options} value={answers[key]} onPick={value => { setAnswers({ ...answers, [key]: value }); close(); }} />,
  });
  const count = answers.who == null ? null : COUNTS[answers.who]!;
  return <div style={{ display: "grid", gap: 16, justifyItems: "start" }}>
    <LinkSentence size={size} parts={[
      "Send this ", part("often", "How often", ["once", "every week", "every month"]),
      " to ", part("who", "Who gets it", Object.keys(COUNTS), "choose who gets it"),
      ", ", part("when", "When it goes", ["today at 14:00", "on Thursday at 10:00", "on Monday at 08:00"]),
      ", from ", part("from", "Who it is from", ["Larkmoor Supply Co.", "Priya Nand", "Nina Hale"]),
      answers.from.endsWith(".") ? "" : ".",
    ]} />
    <Button variant="primary" disabled={count == null} onClick={() => toast(`Set to go to ${count} people.`)}>{count == null ? "Send" : `Send to ${count} people`}</Button>
  </div>;
}

export const PLACE_PEOPLE = ["Priya Nand", "Nina Hale", "Elena Voss", "Marcus Webb", "Aisha Bello", "Hana Sato", "Jonah Pell", "Maja Norrby", "Mateo Ruiz", "Sofia Lind", "Theo Marsh", "Ruth Calder", "Lucas Brandt", "Grace Oduya", "Owen Pryce", "Dara Adeyemi", "Ivo Renner", "Mira Haldane", "Tobias Ingram", "Calla Whitlock", "Bram Ostrander", "Petra Sutcliffe"].map((name, i) => ({
  name, image: i === 1 ? hills("#9fc3df", "#4d7358") : i === 7 ? hills("#e9b9a0", "#6b4a6e") : null,
}));

export function PlacesStates() {
  return <div className="sr-grid">
    <Specimen caption="14 of 20: the six free places stay visible" wide><PeoplePlaces people={PLACE_PEOPLE.slice(0, 14)} goal={20} said="are coming" /></Specimen>
    <Specimen caption="Full"><PeoplePlaces people={PLACE_PEOPLE.slice(0, 8)} goal={8} said="seats are taken" /></Specimen>
    <Specimen caption="More than the goal"><PeoplePlaces people={PLACE_PEOPLE.slice(0, 12)} goal={10} said="are coming" /></Specimen>
    <Specimen caption="Nobody yet"><PeoplePlaces people={[]} goal={10} said="have asked" /></Specimen>
    <Specimen caption="No goal: only the people"><PeoplePlaces people={PLACE_PEOPLE.slice(0, 5)} said="replied" /></Specimen>
    <Specimen caption="Some counted but not passed"><PeoplePlaces people={PLACE_PEOPLE.slice(0, 9)} total={17} goal={20} said="are coming" /></Specimen>
    <Specimen caption="Past forty places: a plain total"><PeoplePlaces people={PLACE_PEOPLE} total={186} goal={250} said="have signed up" /></Specimen>
  </div>;
}

export const TODAY = "2026-12-22";

export const JOBS: JobTimelineJob[] = [
  { id: "tessaly", name: "Tessaly Clinics", detail: "Mezzanine floor", href: "#/time-kit", start: "2026-11-09", end: "2027-01-22", done: 0.4, late: true, note: "Drawings are 3 days late" },
  { id: "orrinfield", name: "Orrinfield Motors", detail: "Tyre racking", start: "2026-11-16", end: "2026-12-18", done: 0.7, note: "Waiting on the last uprights" },
  { id: "harnwick", name: "Harnwick Events", detail: "Store refit", start: "2026-11-30", end: "2027-01-15", done: 0.55 },
  { id: "dunmore", name: "Dunmore Foods", detail: "Cold store", start: "2026-12-07", end: "2027-02-26", done: 0.15 },
  { id: "penhale", name: "Penhale Joinery", detail: "Cantilever bays", start: "2026-11-02", end: "2026-12-11", done: 1 },
  { id: "marsh", name: "Marsh and Sons", detail: "Dock shelving", start: "2027-01-04", end: "2027-03-12" },
  { id: "radley", name: "Radley Books", detail: "Archive shelving", end: "2027-02-05", done: 0 },
  { id: "rafferty", name: "Rafferty Tools", detail: "Picking tunnel", start: "2026-12-14" },
  { id: "kite", name: "Kite Outdoor", detail: "Site survey", note: "Waiting on their floor plan" },
];

const CUSTOMERS = ["Ashworth Dairy", "Brandt Optics", "Calder Print", "Ferry Lane Bakery", "Gable and Co", "Haldane Seeds", "Ingram Freight", "Lind Ceramics", "Marchetti Wines", "Naylor Timber", "Norrby Kitchens", "Oduya Fabrics", "Pryce Electrical", "Renner Glass", "Reyes Imports", "Sato Instruments", "Sutcliffe Paper", "Voss Sport", "Whitlock Paints", "Ford Hardware", "Reid Marine"];
const WORK = ["Pallet racking", "Longspan shelving", "Mezzanine stairs", "Rack inspection", "Packing benches"];
const iso = (days: number) => new Date(Date.UTC(2026, 10, 1) + days * 86_400_000).toISOString().slice(0, 10);

export const MANY_JOBS: JobTimelineJob[] = [...JOBS, ...CUSTOMERS.map((name, i) => {
  const from = (i * 17) % 90, length = 18 + ((i * 29) % 60);
  const past = from + length < 51, ahead = from > 51;
  return { id: name, name, detail: WORK[i % WORK.length], start: iso(from), end: iso(from + length), done: ahead ? 0 : past ? (i % 4 === 0 ? 0.8 : 1) : Math.min(0.9, (51 - from) / length) };
})];

export function JobStates() {
  return <>
    <Specimen caption="Thirty jobs, one line for today" wide><JobTimeline label="All jobs" today={TODAY} jobs={MANY_JOBS} /></Specimen>
    <Specimen caption="In a phone's width the end date moves under the name"><div style={{ width: "100%", maxWidth: 358 }}><JobTimeline label="Jobs, narrow" today={TODAY} jobs={JOBS.slice(0, 6)} /></div></Specimen>
  </>;
}
