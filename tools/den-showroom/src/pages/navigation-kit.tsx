import { useState } from "react";
import { Tabs, TabPanel, type TabsProps } from "@brand/react/Tabs";
import { Pagination, Steps, Accordion, AnchorNav, type StepItem } from "@brand/react/Navigation";
import { Icon } from "@brand/react/icons";
import { Button, Card } from "@brand/react/controls";
import { CardBody } from "@brand/react/Card";
import { Textarea } from "@brand/react/inputs";
import { Field } from "@brand/react/Form";
import { Link } from "@brand/react/Link";
import { Force, InUse, Page, Section, Specimen } from "../kit";
import { Preview } from "../examples";
import { Kbd } from "@brand/react/Kbd";

const meetingTabs = [
  { value: "notes", label: "Notes", icon: <Icon name="notebook-pen" /> },
  { value: "summary", label: "Summary", icon: <Icon name="file-text" /> },
  { value: "transcript", label: "Transcript", icon: <Icon name="audio-lines" />, count: 26 },
  { value: "chat", label: "Chat", icon: <Icon name="message" />, count: 1 },
];
const steps: StepItem[] = [
  { label: "Sent", description: "15 Oct, 11:42", status: "done", href: "#/navigation" },
  { label: "Viewed", description: "15 Oct, 11:43", status: "done", href: "#/navigation" },
  { label: "Signed", description: "Waiting for Marcus", status: "current" },
];
const disclosures = [
  { value: "people", title: "Who needs to sign?", meta: "2 signers", content: <p>Priya Raman has signed. Marcus Ellery has opened the invitation and has two fields to complete.</p> },
  { value: "delivery", title: "Invitation delivery", meta: "1 pending", content: <p>The invitation has been sent to Marcus. There is no delivery receipt yet. You can copy his signing link from the document.</p> },
  { value: "history", title: "What happens after everyone signs?", content: <p>Each signer receives a completed copy. The document and its audit trail stay together in your library.</p> },
];
const sections = [
  { id: "nav-evidence", label: "What the evidence says", level: 2 },
  { id: "nav-themes", label: "Common themes", level: 3 },
  { id: "nav-next", label: "Questions for the next call", level: 2 },
];

/** Steps that move: each press completes the current step, so the accent grows along the line it joins. */
function AdvancingSteps() {
  const labels = ["Sent", "Viewed", "Signed", "Filed"];
  const [at, setAt] = useState(1);
  const items: StepItem[] = labels.map((label, index) => ({ label, status: index < at ? "done" : index === at ? "current" : "upcoming" }));
  return <div style={{ display: "grid", gap: 16 }}>
    <Steps aria-label="Signing progress, advancing" items={items} />
    <div style={{ display: "flex", gap: 8 }}><Button size="sm" disabled={at >= labels.length} onClick={() => setAt(at + 1)}>Complete step</Button><Button size="sm" variant="ghost" onClick={() => setAt(1)}>Start again</Button></div>
  </div>;
}

function MeetingTabs(props: Partial<TabsProps>) {
  return <Tabs label="Meeting sections" defaultValue="summary" items={meetingTabs} {...props}>
    <TabPanel value="notes">Notes taken by Priya during the pricing review.</TabPanel>
    <TabPanel value="summary">Halcyon is ready to move to per-site pricing. Send the redline to Dana by 3 November.</TabPanel>
    <TabPanel value="transcript">26 turns from yesterday’s meeting, ready to review.</TabPanel>
    <TabPanel value="chat">One question from Tom about the onboarding dates.</TabPanel>
  </Tabs>;
}

export function NavigationPage() {
  const [tab, setTab] = useState("summary");
  const [open, setOpen] = useState<string[]>(["people"]);
  return <Page title="Navigation" lede="Move between a record’s views, follow a signing order, or find your place in a long document.">
    <InUse>
      <Section title="A meeting, a signature and the evidence" lede="The Halcyon Health pricing review with its meeting tabs and redline, then a Library document with its contents beside it.">
        <Card title="Q4 pricing review with Halcyon Health">
          <CardBody><MeetingTabs aside={<Link href="#/navigation">Shared documents</Link>} /></CardBody>
          <Accordion flush items={[{ value: "redline", title: "Redline to Dana", meta: "By 3 November", content: <><p>Guarantee UK hosting and a two-week onboarding period for new sites.</p><Steps aria-label="Contract progress" items={steps} /></> }]} defaultValue="redline" />
        </Card>
        <div className="sr-document-composition">
          <AnchorNav updateHistory={false} items={sections} offset={24} />
          <Card title="Running objections" subtitle="What prospects push back on, and what they keep asking for.">
            <CardBody reading>
            <section>
              <h3 id="nav-evidence" tabIndex={-1} className="fx-card-title fx-focusable">What the evidence says</h3>
              <p>Keep a prospect’s own words beside the meeting or call that supports them. A summary helps someone scan the record; the original conversation explains the detail.</p>
              <p>For Halcyon Health, the open questions are hosting, onboarding and the renewal date. These belong in the redline and in the agenda for the next review.</p>
            </section>
            <section>
              <h4 id="nav-themes" tabIndex={-1} className="fx-card-title fx-focusable">Common themes</h4>
              <p>“We build in-house” needs a different follow-up from “not now”. Ask what the existing tool does well, what still takes manual work and who owns the next decision.</p>
              <Accordion flush items={[{ value: "question", title: "A useful follow-up", content: "What would have to change for this to become a priority?" }]} />
            </section>
            <section>
              <h3 id="nav-next" tabIndex={-1} className="fx-card-title fx-focusable">Questions for the next call</h3>
              <p>Confirm who reviews the redline, who signs the agreement and which onboarding dates the team can commit to.</p>
            </section>
            </CardBody>
          </Card>
        </div>
      </Section>
    </InUse>
    <Section title="Tabs" lede="Switches between views of one record, such as a meeting's notes, summary and transcript. Use line tabs on a page and pills inside a composer; link tabs keep the view in the address.">
      <div className="sr-grid">
        <Specimen wide caption="Line tabs, icons, counts and an aside"><MeetingTabs aside={<Link href="#/navigation">roster-template.csv</Link>} /></Specimen>
        <Specimen wide caption="Controlled, automatic activation"><MeetingTabs value={tab} onValueChange={setTab} /></Specimen>
        <Specimen wide caption="Manual activation, remembered for this session"><MeetingTabs activation="manual" remember="den.navigation.manual" /></Specimen>
        <Specimen caption="Pills inside a composer"><Tabs label="Message type" variant="pills" defaultValue="reply" items={[{ value: "reply", label: "Reply" }, { value: "note", label: "Internal note" }]}><TabPanel value="reply"><Field label="Visible to the visitor"><Textarea placeholder="Write a reply…" /></Field></TabPanel><TabPanel value="note"><Field label="Only your team sees this"><Textarea placeholder="Add an internal note…" /></Field></TabPanel></Tabs></Specimen>
        <Specimen caption="Disabled tab, and a zero count"><Tabs label="Record views" items={[{ value: "activity", label: "Activity", count: 0 }, { value: "files", label: "Files", disabled: true }]}><TabPanel value="activity">No activity recorded yet.</TabPanel><TabPanel value="files">Files are unavailable.</TabPanel></Tabs></Specimen>
        <Specimen caption="Empty"><Tabs label="No saved views" items={[]} /></Specimen>
        <Specimen caption="No current tab: a builder inspector showing a field"><Tabs label="Inspector sections" variant="pills" size="sm" value={null} items={[{ value: "form", label: "Form" }, { value: "welcome", label: "Welcome" }, { value: "theme", label: "Theme" }]} /></Specimen>
        {(["line", "pills"] as const).flatMap(variant => ["hover", "focus", "pressed"].map(state => <Specimen key={`${variant}-${state}`} caption={`${variant}: selected, ${state}`}><Force state={state} target=".fx-tab[data-current]"><Tabs label={`${variant} ${state}`} variant={variant} items={[{ value: "summary", label: "Summary" }, { value: "notes", label: "Notes" }]}><TabPanel value="summary">The selected tab keeps its own focus ring.</TabPanel><TabPanel value="notes">Review notes.</TabPanel></Tabs></Force></Specimen>))}
        {(["touch", "default", "sm", "xs"] as const).map(size => <Specimen key={size} caption={`Size: ${size}`}><Tabs label={`${size} views`} variant="pills" size={size} items={[{ value: "reply", label: "Reply" }, { value: "note", label: "Internal note" }]}><TabPanel value="reply">Visible to the visitor.</TabPanel><TabPanel value="note">Only your team sees this.</TabPanel></Tabs></Specimen>)}
        <Specimen caption="Narrow, many tabs, long label"><div style={{ width: "100%", maxWidth: 280 }}><MeetingTabs items={[...meetingTabs, { value: "files", label: "Documents shared with external collaborators" }, { value: "decisions", label: "Decisions", count: 12 }]}><TabPanel value="summary">Scroll the tab strip to see the other views.</TabPanel><TabPanel value="notes">Meeting notes.</TabPanel><TabPanel value="transcript">Meeting transcript.</TabPanel><TabPanel value="chat">Meeting chat.</TabPanel><TabPanel value="files">Shared documents.</TabPanel><TabPanel value="decisions">Agreed decisions.</TabPanel></MeetingTabs></div></Specimen>
        <Specimen caption="Link tabs, query retained, replace history"><Tabs label="Document views" defaultValue="overview" baseHref="/documents/nda?owner=dana" replace onNavigate={() => {}} items={[{ value: "overview", label: "Overview", href: "?tab=overview" }, { value: "audit", label: "Audit trail", href: "?tab=audit", count: 12 }]}><TabPanel value="overview">Mutual NDA, Lumenworks: two signers, sent on 15 October.</TabPanel><TabPanel value="audit">The invitation was sent at 11:42.</TabPanel></Tabs></Specimen>
      </div>
    </Section>
    <Section title="Pagination" lede="Moves through a long list a page at a time and says which rows you are seeing. Pages follow a cursor, so there are no page numbers to jump between.">
      <div className="sr-grid">
        <Specimen wide caption="Middle of a list"><Pagination from={21} to={40} total={132} prevHref="#/navigation?before=21" nextHref="#/navigation?after=40" /></Specimen>
        <Specimen caption="First page"><Pagination from={1} to={20} total={132} nextHref="#/navigation?after=20" /></Specimen>
        <Specimen caption="Last page"><Pagination from={121} to={132} total={132} prevHref="#/navigation?before=121" /></Specimen>
        <Specimen caption="Empty"><Pagination from={0} to={0} total={0} label="No documents yet" /></Specimen>
        <Specimen caption="Total unknown"><Pagination from={21} to={40} prevHref="#/navigation" nextHref="#/navigation" /></Specimen>
        {["hover", "focus", "pressed"].map(state => <Specimen key={state} caption={state}><Force state={state}><Pagination from={21} to={40} total={132} prevHref="#/navigation" nextHref="#/navigation" /></Force></Specimen>)}
        <Specimen caption="Long label at 240px"><div style={{ width: "100%", maxWidth: 240 }}><Pagination from={1} to={20} label="Showing the latest signed documents shared with Northwind Robotics" nextHref="#/navigation" /></div></Specimen>
      </div>
    </Section>
    <Section title="Steps" lede="Shows where something stands in a fixed sequence, such as sent, viewed and signed. Only completed steps can be links.">
      <div className="sr-grid">
        <Specimen wide caption="Signing in progress"><Steps aria-label="Signing progress" items={steps} /></Specimen>
        <Specimen wide caption="Advancing: a step that joins the next fills its line"><AdvancingSteps /></Specimen>
        <Specimen caption="Vertical, every state"><Steps orientation="vertical" aria-label="Import progress" items={[{ label: "Upload", status: "done", href: "#/navigation" }, { label: "Match columns", status: "current", description: "Check the company name and email columns." }, { label: "Review", status: "error", description: "Two rows need an email address." }, { label: "Import", status: "upcoming" }]} /></Specimen>
        <Specimen caption="A glyph in place of the number: waiting for a signature"><Steps aria-label="Marcus's signing progress" items={[{ label: "Sent", status: "done", description: "15 Oct, 10:02" }, { label: "Viewed", status: "done", description: "15 Oct, 11:20" }, { label: "Signed", status: "current", description: "Waiting for Marcus", icon: <Icon name="signature" /> }]} /></Specimen>
        <Specimen caption="All complete"><Steps items={steps.map(item => ({ ...item, status: "done" }))} /></Specimen>
        <Specimen caption="Not started"><Steps items={steps.map(item => ({ ...item, status: "upcoming", description: undefined }))} /></Specimen>
        <Specimen caption="Narrow, long text"><div style={{ width: "100%", maxWidth: 240 }}><Steps items={[{ label: "Send to everyone at Northwind Robotics", status: "done", href: "#/navigation" }, { label: "Review the onboarding agreement with your legal team", status: "current" }, { label: "Sign", status: "upcoming" }]} /></div></Specimen>
        {["hover", "focus", "pressed"].map(state => <Specimen key={state} caption={`Completed link: ${state}`}><Force state={state}><Steps orientation="vertical" items={steps} /></Force></Specimen>)}
        <Specimen caption="Empty"><Steps items={[]} /></Specimen>
      </div>
    </Section>
    <Section title="Accordion" lede="Folds secondary detail under headings people open when they need it, such as who still has to sign. It works without JavaScript and can sit flush inside a card.">
      <div className="sr-grid">
        <Specimen caption="Single, one open"><Accordion items={disclosures} defaultValue="people" /></Specimen>
        <Specimen caption="Multiple, controlled"><Accordion type="multiple" items={disclosures} value={open} onValueChange={setOpen} /></Specimen>
        <Specimen caption="Closed, nested disclosure"><Accordion items={[{ value: "audit", title: "Audit details", meta: "12 events", content: <Accordion flush items={[{ value: "sent", title: "Invitation sent", meta: "11:42", content: "Sent by Dana Whitfield to both signers." }]} /> }]} /></Specimen>
        <Specimen caption="Flush card footer"><Card><CardBody size="sm"><p className="fx-hint">Mutual NDA, Lumenworks</p></CardBody><Accordion flush items={disclosures.slice(0, 1)} /></Card></Specimen>
        {["hover", "focus", "pressed"].map(state => <Specimen key={state} caption={`Summary: ${state}`}><Force state={state} target="summary"><Accordion items={disclosures.slice(0, 1)} /></Force></Specimen>)}
        <Specimen caption="Long title and meta at 240px"><div style={{ width: "100%", maxWidth: 240 }}><Accordion items={[{ value: "people", title: "People who still need to complete their signing fields", meta: "2 signers invited", content: "Marcus has two fields to complete before the document can be finalised." }]} /></div></Specimen>
        <Specimen caption="Empty"><Accordion items={[]} /></Specimen>
      </div>
    </Section>
    <Section title="AnchorNav" lede="The contents of a long page, which follows you as you scroll; this page wears one too. Following a link moves keyboard focus to its heading.">
      <div className="sr-grid">
        <Specimen caption="Nested sections"><AnchorNav updateHistory={false} items={sections} /></Specimen>
        {["hover", "focus", "pressed"].map(state => <Specimen key={state} caption={`Current link: ${state}`}><Force state={state} target=".fx-anchor-link"><AnchorNav updateHistory={false} items={sections} /></Force></Specimen>)}
        <Specimen caption="Long label at 240px"><div style={{ width: "100%", maxWidth: 240 }}><AnchorNav updateHistory={false} items={[{ id: "nav-evidence", label: "What prospects push back on, and what they keep asking for", level: 2 }, { id: "nav-next", label: "Next steps", level: 3 }]} /></div></Specimen>
        <Specimen caption="Empty"><AnchorNav updateHistory={false} items={[]} /></Specimen>
      </div>
    </Section>
    <Section title="Rail" lede="The product's navigation: groups of pages, pins, a collapse to the 72px icon column, a drag-resize edge and a drawer on a phone. Mount one per shell, beside SuiteKeys; everything it remembers lives under its one storageKey.">
      <Specimen caption="The rail beside this page is a live Rail"><p className="sr-story">Press <Kbd keys={["["]} /> to collapse it, drag its edge to resize it, and move between its rows with <Kbd keys={["ArrowUp"]} /> and <Kbd keys={["ArrowDown"]} />. On a phone it is the bar at the top and its drawer.</p></Specimen>
    </Section>
    <Section title="AppSwitcher and LetterMark" lede="The Suite row in the rail: one button, and a menu of every Codefox product this installation can reach. Its links come from suiteLinks on the server, so a product this box does not run is left out; with nowhere else to go it draws nothing. LetterMark is a product's two letters on its registry colour.">
      <div className="sr-grid">
        <Specimen caption="On the rail"><div className="fx-rail" style={{ display: "block", position: "static", height: "auto", width: "100%", maxWidth: 248, padding: 12, boxSizing: "border-box", border: 0 }}><Preview of="AppSwitcher/AppSwitcher" /></div></Specimen>
        <Specimen caption="LetterMark"><div className="fx-rail" style={{ display: "block", position: "static", height: "auto", width: "100%", maxWidth: 248, padding: 12, boxSizing: "border-box", border: 0 }}><Preview of="AppSwitcher/LetterMark" /></div></Specimen>
        <Specimen caption="Dock"><Preview of="Dock/Dock" /></Specimen>
      </div>
    </Section>
    <Section title="CommandPalette and SuiteKeys" lede="SuiteKeys holds the suite's global keys and the two dialogs they open: the palette and the shortcut sheet. Mount it once per shell and pass the rail's rows as its destinations. CommandPalette is the palette's body, and PaletteTrigger is the visible way in for people who have never pressed the chord.">
      <Specimen caption="This showroom mounts SuiteKeys; the trigger opens its palette"><div className="sr-row"><Preview of="CommandPalette/PaletteTrigger" /><span className="fx-hint">or press <Kbd keys={["mod", "K"]} />, and <Kbd keys={["?"]} /> for the shortcut sheet</span></div></Specimen>
    </Section>
    <Section title="ShortcutSheet" lede="The shortcut sheet: a dialog's content listing the suite's own keys, then the product's sections. SuiteKeys opens it on the ? key with the product's extra sections; draw it yourself only inside a Dialog.">
      <Specimen caption="With one product section"><Preview of="CommandPalette/ShortcutSheet" /></Specimen>
    </Section>
    <Section title="Highlight" lede="Bolds the letters the palette's fuzzy match walked. Nothing is marked when the text itself did not match, so a row found by another field gets no stray bold.">
      <Specimen caption="mnda in Mutual NDA"><Preview of="Highlight/Highlight" /></Specimen>
    </Section>
    <Section title="Behaviour islands" lede="The client halves of Accordion and AnchorNav, which mount them for you. Use one directly only over server-rendered markup of your own, passing the root's id.">
      <Specimen wide caption="Native details made single-open"><Preview of="Tabs/AccordionBehaviour" /></Specimen>
    </Section>
  </Page>;
}
