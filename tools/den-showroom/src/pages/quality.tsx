import { useRef, useState, type FormEvent } from "react";
import { BackgroundStatus, finishWork, startWork, updateWork } from "@brand/react/BackgroundWork";
import { Button, Chip } from "@brand/react/controls";
import { useConfirm } from "@brand/react/Dialog";
import { Figure, FiguresBand } from "@brand/react/Figures";
import { Field } from "@brand/react/Form";
import { Facts, TopBar } from "@brand/react/Frame";
import { Help } from "@brand/react/Help";
import { Input, Textarea } from "@brand/react/inputs";
import { List, ListItem } from "@brand/react/List";
import { Table, TBody, Td, Th, THead, Tr } from "@brand/react/Table";
import { toast } from "@brand/react/Toaster";
import plainWords from "@brand/copy/plain-words.json";
import { findPlainWords, plainWordsFor, type PlainWordsList } from "@brand/testing/words.mjs";
import { Page, Section, Specimen } from "../kit";
import { Usage } from "../documentation";
import type { PageProps } from "./index";

const GATES: [gate: string, rule: string, enforced: string][] = [
  ["G1 Undo or name it", "A destructive action offers Undo, or confirms naming what it discards", "brand test (no danger confirm without a message, in any product); kit undoOrNameIt"],
  ["G2 One place for background work", "Work that outlives the click shows in the top bar and ends in the bell", "BackgroundStatus and background-work.ts, with their tests"],
  ["G3 Help says what it shows", "Every screen's Help says what that screen shows", "kit helpSaysWhatItShows"],
  ["G4 Plain words", "No plain-words entry and no raw identifier on a member screen", "copy/plain-words.json; kit plainWords; the grep, over the library's own words too"],
  ["G5 One frame", "Title, head band, head buttons and edges identical across screens", "kit frame"],
  ["G6 Warn before it leaves", "Sending outside the organisation warns first and names who will see it", "kit warnBeforeItLeaves"],
  ["G7 A failure says what to do", "A refusal keeps what was typed, says where and what next, takes the focus", "kit failureSaysWhatToDo; ActionForm and toastError already"],
  ["G8 Figures lead somewhere", "A tile opens its list; a filter figure applies its filter and clears it", "kit figuresLeadSomewhere"],
  ["G9 Everything within reach", "Ctrl K finds every rail page and every thing a capped group hides", "kit everythingWithinReach; thingsGroup's destinations"],
  ["G10 Keys that last", "The sheet is built from the keys; a capped group takes no letter", "brand tests (key: false, no hand-typed g row)"],
  ["G11 Escape always works", "Escape closes every overlay and gives the focus back", "brand test and its browser proof"],
];

const DOCUMENTS = [
  { id: "nda", name: "Mutual NDA, Lumenworks", status: "Out for signature" },
  { id: "order", name: "Q4 Renewal Order Form", status: "Out for signature" },
  { id: "addendum", name: "Reseller Addendum", status: "Declined" },
  { id: "sow", name: "Statement of work, Halcyon", status: "Completed" },
];

function UndoNotConfirm() {
  const [rows, setRows] = useState(DOCUMENTS.slice(0, 3));
  const remove = (id: string) => {
    const at = rows.findIndex(row => row.id === id);
    const row = rows[at]!;
    setRows(rows.filter(other => other.id !== id));
    toast(`${row.name} removed from this list`, { action: { label: "Undo", onClick: () => setRows(now => [...now.slice(0, at), row, ...now.slice(at)]) } });
  };
  return <List label="Documents to chase">{rows.map(row => <ListItem key={row.id} title={row.name} sub={row.status} trail={<Button size="sm" onClick={() => remove(row.id)}>Remove {row.name}</Button>} />)}</List>;
}

function NamedConfirm() {
  const confirm = useConfirm();
  const [said, setSaid] = useState("Mutual NDA, Lumenworks is out for signature.");
  return <div style={{ display: "grid", gap: 8 }}>
    <div><Button variant="danger" onClick={async () => {
      const yes = await confirm({ title: "Void Mutual NDA, Lumenworks?", message: "Priya Raman's signature from 11:42 will be discarded, and Marcus Ellery's link will stop working. Both will be emailed. This can't be undone.", confirmLabel: "Void document" });
      setSaid(yes ? "Voided (in this example only)." : "Kept: nothing was discarded.");
    }}>Void document</Button></div>
    <p className="fx-hint" role="status">{said}</p>
  </div>;
}

function WarnFirst() {
  const confirm = useConfirm();
  const [said, setSaid] = useState("Nothing has been shared.");
  return <div style={{ display: "grid", gap: 8 }}>
    <div><Button onClick={async () => {
      const yes = await confirm({ title: "Share Pricing v2 with Acme Logistics?", message: "Two people at Acme Logistics, outside Northwind, will be able to open it in the room until 30 November.", confirmLabel: "Share with Acme Logistics", tone: "primary" });
      setSaid(yes ? "Shared (in this example only)." : "Not shared.");
    }}>Share Pricing v2</Button></div>
    <p className="fx-hint" role="status">{said}</p>
  </div>;
}

function OneQuietPlace() {
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  return <div style={{ display: "grid", gap: 12 }}>
    <TopBar crumbs={[{ label: "Sales" }]} sync={<BackgroundStatus />} />
    <div><Button onClick={() => {
      timers.current.forEach(clearTimeout);
      startWork("quality-import", "The Sales import", { total: 6 });
      timers.current = [1, 2, 3, 4, 5, 6].map(done => setTimeout(() => updateWork("quality-import", { done }), done * 400));
      timers.current.push(setTimeout(() => finishWork("quality-import", { detail: "264 pages from git" }), 2_800));
    }}>Import Sales from git</Button></div>
  </div>;
}

function FilterFigures() {
  const [only, setOnly] = useState<string | null>(null);
  const counted = (status: string) => DOCUMENTS.filter(doc => doc.status === status).length;
  return <div style={{ display: "grid", gap: 12 }}>
    <FiguresBand label="Documents at a glance">
      {["Out for signature", "Declined"].map(status => <Figure key={status} name={status} value={counted(status)} unit={counted(status) === 1 ? "document" : "documents"} tone={status === "Declined" ? "urgent" : "plain"} pressed={only === status} onPress={() => setOnly(only === status ? null : status)} />)}
      <Figure name="Completed" value={counted("Completed")} detail="Sealed, certificate attached" />
    </FiguresBand>
    <List label="Documents">{DOCUMENTS.filter(doc => !only || doc.status === only).map(doc => <ListItem key={doc.id} title={doc.name} sub={doc.status} />)}</List>
  </div>;
}

function PlainWordsCheck() {
  const [text, setText] = useState("New artifact · imported by Jordan Reyes <jordan@northwind.example> · AI (MCP)");
  const hits = findPlainWords(text, plainWordsFor(plainWords as PlainWordsList, { product: "library" }));
  return <div style={{ display: "grid", gap: 12, maxWidth: 640 }}>
    <Field label="A sentence for a member's screen" hint="Checked against copy/plain-words.json as you type, with Vulpes' own entries."><Textarea value={text} onChange={event => setText(event.target.value)} rows={2} /></Field>
    <div role="status">{hits.length
      ? <ul className="fx-hint" style={{ margin: 0, paddingInlineStart: 18 }}>{hits.map((hit, i) => <li key={i}><b>{hit.text}</b> ({hit.term}){hit.instead ? <>: say {hit.instead}</> : null}</li>)}</ul>
      : <Chip tone="success" size="sm">Plain words throughout</Chip>}</div>
  </div>;
}

function SaysWhatToDo() {
  const [error, setError] = useState<string | undefined>();
  const [done, setDone] = useState("");
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const email = String(new FormData(event.currentTarget).get("signer") ?? "");
    if (!email.includes("@")) { setError("Enter the signer's email address, such as priya@lumenworks.example."); event.currentTarget.querySelector<HTMLInputElement>("input[name=signer]")?.focus(); return; }
    setError(undefined); setDone(`The link goes to ${email} (in this example only).`);
  };
  return <form aria-label="Add a signer" noValidate onSubmit={submit} style={{ display: "grid", gap: 12, maxWidth: 420 }}>
    <Field label="Signer's name"><Input name="name" defaultValue="Priya Raman" /></Field>
    <Field label="Signer's email" error={error} required><Input name="signer" type="email" required /></Field>
    <div><Button type="submit" variant="primary">Add signer</Button></div>
    <p className="fx-hint" role="status">{done}</p>
  </form>;
}

export function QualityPage(_: PageProps) {
  const [help, setHelp] = useState(false);
  return <Page title="Quality" lede="What done means for a product: the bar a release is scored against, taste first, and each gate with its pattern live.">
    <Section title="The bar" lede="The four-lens review each phase, launch or canon move, on Nielsen's ten heuristics scored 0 to 4.">
      <Specimen caption="The rules" wide><Facts items={[
        { label: "To launch", value: "36 or more of 40, excellent" },
        { label: "To ship at all", value: "30 or more, where the canon's own screens score" },
        { label: "Every score", value: "comes with its reasons: what held it below 4, with the shot and the measure" },
        { label: "Taste first", value: "a gate checks behaviour and never decides a colour, size, weight or shape; judgement is a guide, never a veto" },
      ]} /></Specimen>
    </Section>
    <Section title="The gates" lede="Behaviour a test can check, per product: a brand test where a shared component can hold it for everyone, the kit in packages/brand/testing where only the running product shows it.">
      <Table caption="The eleven gates"><THead><Tr><Th>Gate</Th><Th>Rule</Th><Th>Enforced by</Th></Tr></THead>
        <TBody>{GATES.map(([gate, rule, enforced]) => <Tr key={gate}><Td>{gate}</Td><Td>{rule}</Td><Td>{enforced}</Td></Tr>)}</TBody></Table>
      <Usage label="Running the kit in a product's e2e" code={`import { test } from "@playwright/test";
import { frame, plainWords, helpSaysWhatItShows } from "../packages/brand/testing/index.mjs";

const routes = ["/", "/spaces/sales", "/rooms", "/settings"];
test("G5 one frame", async ({ page }) => { await frame(page, { routes }); });
test("G4 plain words", async ({ page }) => { await plainWords(page, { routes, product: "library" }); });
test("G3 Help says what it shows", async ({ page }) => { await helpSaysWhatItShows(page, { routes }); });`} />
    </Section>
    <Section title="Undo, not confirm (G1)" lede="Where an action can be reversed it happens at once and the toast offers Undo; nothing asks first.">
      <Specimen caption="Remove a document from the list, then Undo"><UndoNotConfirm /></Specimen>
    </Section>
    <Section title="A confirm that names what it discards (G1)" lede="Kept for what cannot be undone: the title names the object, the message what goes, and Cancel holds the focus.">
      <Specimen caption="Void a document out for signature"><NamedConfirm /></Specimen>
    </Section>
    <Section title="One quiet place for background work (G2)" lede="The top bar draws nothing until something runs, then one line with its progress; the end goes to the bell.">
      <Specimen caption="An import from git" wide><OneQuietPlace /></Specimen>
    </Section>
    <Section title="Help says what this page shows (G3)" lede="Written only from what the page shows, then the keys and the docs.">
      <Specimen caption="This page's Help"><Help about={<p>The quality bar, the eleven gates with how each is enforced, and a live example of each pattern a gate checks.</p>} shortcuts={[]} docs={null} open={help} onOpenChange={setHelp} /></Specimen>
    </Section>
    <Section title="A figure that filters (G8)" lede="A figure naming a status the list can filter by is the filter: press it, the list narrows; press again, it clears.">
      <Specimen caption="Out for signature and Declined filter the list" wide><FilterFigures /></Specimen>
    </Section>
    <Section title="Warn before it leaves (G6)" lede="Anything that sends material outside the organisation, or into another party's room, says who will see it before it goes.">
      <Specimen caption="Share a page into a client's room"><WarnFirst /></Specimen>
    </Section>
    <Section title="A failure says what to do (G7)" lede="The refusal says what is wrong and what to type, where it went wrong; nothing typed is lost.">
      <Specimen caption="Add a signer without an email"><SaysWhatToDo /></Specimen>
    </Section>
    <Section title="Plain words (G4)" lede="The list is data each product extends; the kit reads every member screen against it and the grep reads the source.">
      <Specimen caption="Type a sentence" wide><PlainWordsCheck /></Specimen>
    </Section>
  </Page>;
}
