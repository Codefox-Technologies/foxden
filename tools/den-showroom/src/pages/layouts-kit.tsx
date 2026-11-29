import { useState, type ReactNode } from "react";
import { SplitPane, ListPane } from "@brand/react/SplitPane";
import { SettingsLayout, SettingsSection, DetailLayout, Workspace, type SettingsNavGroup, type WorkspacePane } from "@brand/react/Layouts";
import { PaletteItem, OptionList, SignerTile } from "@brand/react/Builder";
import type { ControlSize } from "@brand/react/vocabulary";
import { Button, Card, CardBody, Chip, IconButton } from "@brand/react/controls";
import { CardHeader } from "@brand/react/Card";
import { Field } from "@brand/react/Form";
import { Input } from "@brand/react/inputs";
import { Switch } from "@brand/react/Choice";
import { SettingsGroup, SettingsRow, Facts } from "@brand/react/Frame";
import { Avatar, Person } from "@brand/react/Avatar";
import { List, ListItem } from "@brand/react/List";
import { Tabs } from "@brand/react/Tabs";
import { Icon } from "@brand/react/icons";
import { Force, InUse, Page, Section, Specimen } from "../kit";
import { Preview } from "../examples";

const sizes: ControlSize[] = ["touch", "default", "sm", "xs"];
const signers = [
  { value: "priya", label: "Priya Raman", icon: <Avatar name="Priya Raman" hue="bronze" size="xs" />, hint: "4 fields" },
  { value: "tobias", label: "Tobias Kerr", icon: <Avatar name="Tobias Kerr" hue="azure" size="xs" />, hint: "3 fields" },
];
const conversations = [
  { name: "Daniel Osei", subject: "Stove will not light after cleaning", message: "The replacement burner has arrived. I can try fitting it this afternoon." },
  { name: "Isabel Moreno", subject: "Waterproofing advice", message: "Is the spray suitable for the seams as well as the jacket panels?" },
  { name: "Marcus Webb", subject: "Where is my order NW-48177?", message: "I am heading off on Saturday, so I need the boots before Friday." },
];
const signerFields = [
  { label: "Checkbox", icon: <Icon name="square-check" /> }, { label: "Initials", icon: <Icon name="pen-line" /> },
  { label: "Signature", icon: <Icon name="signature" /> }, { label: "Date", icon: <Icon name="calendar" /> },
];
function IconButtonRemove({ name }: { name: string }) { return <IconButton variant="ghost" aria-label={`Remove ${name}`} onClick={() => {}}><Icon name="x" /></IconButton>; }
function Narrow({ children }: { children: ReactNode }) { return <div style={{ width: "100%", maxWidth: 340 }}>{children}</div>; }
function Inbox({ suffix, side = "start", collapsed = false }: { suffix: string; side?: "start" | "end"; collapsed?: boolean }) {
  const [selected, setSelected] = useState(2);
  const [filter, setFilter] = useState("all");
  const person = conversations[selected]!;
  return <SplitPane storageKey={`showroom-layout-${suffix}`} label="Inbox" detailLabel="Conversation" side={side} defaultSize={300} min={220} max={440} collapsible defaultCollapsed={collapsed}>
    <ListPane title="Inbox" count={3} tabs={<Tabs label="Conversations" variant="pills" value={filter} onValueChange={setFilter} onNavigate={() => {}} items={[{ value: "all", label: "All", href: "?view=all" }, { value: "needs-me", label: "Needs me", count: 1, href: "?view=needs-me" }]} />}>
      <List label="Conversations">{conversations.map((item, i) => filter === "all" || i === 2 ? <ListItem key={item.name} title={item.name} sub={item.subject} lead={<Avatar name={item.name} size="sm" />} current={selected === i} onSelect={() => setSelected(i)} /> : null)}</List>
    </ListPane>
    <CardBody><div className="sr-stack"><Person name={person.name} detail={person.subject} /><p>{person.message}</p><Chip tone="warning">Needs a reply</Chip><Field label="Reply"><Input placeholder="Write a reply" /></Field></div></CardBody>
  </SplitPane>;
}

// One registry feeds both navigation and the section router, as in Arctic.
const settingsSections = [
  { id: "profile", group: "Workspace", label: "Workspace profile", icon: "users" as const, purpose: "The name people see on invitations and meeting notes." },
  { id: "calendar", group: "You", label: "Calendar", icon: "calendar" as const, purpose: "Choose which meetings your notetaker joins." },
  { id: "recaps", group: "You", label: "Recap email", icon: "mail" as const, purpose: "Keep meeting outcomes close after the call ends." },
];
function SettingsDemo({ id }: { id: string }) {
  const [active, setActive] = useState("profile");
  const [saved, setSaved] = useState(false);
  const section = settingsSections.find(item => item.id === active)!;
  const nav: SettingsNavGroup[] = ["Workspace", "You"].map(group => ({ group, items: settingsSections.filter(item => item.group === group).map(item => ({
    href: `?tab=${item.id}#${id}`, label: item.label, icon: <Icon name={item.icon} />, current: active === item.id,
    onClick: event => { event.preventDefault(); setActive(item.id); setSaved(false); const menu = event.currentTarget.closest("details"); if (menu) menu.open = false; },
  })) }));
  return <SettingsLayout id={id} nav={nav} title="Settings">
    <SettingsSection icon={<Icon name={section.icon} />} title={section.label} description={section.purpose} actions={<Button size="sm" onClick={() => setSaved(true)}>{saved ? "Saved" : "Save changes"}</Button>}>
      {active === "profile" ? <div className="sr-stack"><Field label="Workspace name"><Input defaultValue="Northwind Robotics" /></Field><Field label="Team description"><Input defaultValue="Customer operations and engineering" /></Field></div> : <SettingsGroup><SettingsRow label={active === "calendar" ? "Join scheduled meetings" : "Send a recap"} hint={active === "calendar" ? "Only events you have accepted." : "A summary of decisions and next steps."} control={<Switch label={active === "calendar" ? "Auto-join" : "Email recaps"} defaultChecked />} /></SettingsGroup>}
    </SettingsSection>
  </SettingsLayout>;
}
function TranscriptDetail() {
  return <DetailLayout asideTitle="Speakers" asideTitleHidden main={<Card title="Transcript" subtitle="Q4 pricing review, 31 minutes"><CardBody reading><p>Priya: Halcyon wants per-site pricing if UK hosting is guaranteed.</p><p>Dana: Then the redline goes out before 3 November.</p></CardBody></Card>}
    aside={<Card><CardHeader title="Speakers" count={2} aside="by talk time" /><CardBody><div className="sr-stack"><Person name="Priya Raman" detail="18 minutes" /><Person name="Dana Whitfield" detail="13 minutes" /></div></CardBody></Card>} />;
}
function DetailDemo() {
  return <DetailLayout main={<Card title="Q4 pricing review with Halcyon Health" subtitle="Yesterday, 11:00 to 11:31"><CardBody reading><p>Halcyon is ready to move to per-site pricing if the agreement guarantees UK hosting and a two-week onboarding period for new sites.</p><p>The next step is a redline for Dana before 3 November, ahead of the board meeting on 12 November.</p></CardBody></Card>}
    asideTitle="Meeting details" aside={<><Card title="Owner"><CardBody><Person name="Priya Raman" detail="Customer partnerships" /></CardBody></Card><Card title="Next steps"><CardBody><Facts items={[{ label: "Action items", value: "3 open" }, { label: "Next deadline", value: "3 November" }]} /></CardBody></Card></>} />;
}
function BuilderDemo({ collapsed = false }: { collapsed?: boolean }) {
  const [signer, setSigner] = useState("priya");
  const [fields, setFields] = useState<Array<{ label: string; signer: string }>>([]);
  const [notice, setNotice] = useState("");
  const palette = [{ label: "Signature", icon: "signature" as const }, { label: "Date", icon: "calendar" as const }, { label: "Name", icon: "user" as const }, { label: "Checkbox", icon: "square-check-big" as const }];
  const insert = (label: string) => { setFields(current => [...current, { label, signer }]); setNotice(`${label} added for ${signers.find(person => person.value === signer)!.label}.`); };
  return <Workspace startOpen={!collapsed} endOpen={!collapsed} startCount={fields.length || undefined} startActions={<Button size="sm" onClick={() => setNotice("Detecting fields is outside this preview.")}><Icon name="sparkles" />Detect fields</Button>}
    endLabel="Signers" endCount={signers.length} endActions={<Button size="sm" onClick={() => setNotice("Adding a recipient is outside this preview.")}><Icon name="user-plus" />Add recipient</Button>} start={<div className="sr-stack">
    <OptionList label="Place fields for" items={signers} value={signer} onValueChange={setSigner} />
    {palette.map(item => <PaletteItem key={item.label} icon={<Icon name={item.icon} />} label={item.label} hint={`Insert a ${item.label.toLowerCase()} field`} onInsert={() => insert(item.label)} />)}
    <p className="fx-form-hint">Choose a signer, then click a field or drag it onto the page.</p>
  </div>} canvas={<div onDragOver={event => event.preventDefault()} onDrop={event => { event.preventDefault(); const label = event.dataTransfer.getData("text/plain"); if (palette.some(item => item.label === label)) insert(label); }}>
    <Card title="Q4 Renewal Order Form" subtitle="Northwind Group and Lumenworks Studio"><CardBody reading><p>Platform licence for 250 seats, from 1 January to 31 December 2027.</p><p>GBP 84,000 per year, invoiced annually in advance. Priority support with a four-hour response target during UK business hours.</p><div style={{ minHeight: 120 }} />
      {fields.length === 0 ? <p className="fx-form-hint">No fields placed. Choose Signature to begin.</p> : <List label="Placed fields">{fields.map((field, i) => <ListItem key={i} title={field.label} sub={signers.find(item => item.value === field.signer)!.label} lead={<Avatar name={signers.find(item => item.value === field.signer)!.label} size="xs" />} trail={<Button size="xs" aria-label={`Remove ${field.label} field ${i + 1}`} onClick={() => setFields(current => current.filter((_, at) => at !== i))}><Icon name="x" /></Button>} />)}</List>}
    </CardBody></Card><p className="fx-form-hint" role="status">{notice}</p>
  </div>} end={<div className="sr-stack"><Person name="Priya Raman" hue="bronze" detail="p.raman@lumenworks.example" /><Person name="Tobias Kerr" hue="azure" detail="t.kerr@northwind.example" /><Facts items={[{ label: "Signing order", value: "In parallel" }, { label: "Placed fields", value: fields.length }]} /><Button disabled={!fields.length} onClick={() => setNotice("This is what Tobias will see. Nothing has been sent yet.")}>Preview as signer</Button></div>} />;
}

function FilledWorkspace() {
  const [pane, setPane] = useState<WorkspacePane>("canvas");
  const rows = (prefix: string) => Array.from({ length: 14 }, (_, i) => <p key={i}>{prefix} {i + 1}</p>);
  return <div style={{ height: 360, display: "flex" }}><Workspace fill pane={pane} onPaneChange={setPane} startLabel="Outline" canvasLabel="Form canvas"
    start={rows("Question")} canvas={<Card title="Page 1 of 3"><CardBody reading>{rows("Paragraph")}</CardBody></Card>} end={rows("Setting")} /></div>;
}
export function LayoutsKitPage() {
  const [insertions, setInsertions] = useState(0);
  return <Page title="Layouts" lede="Working space for lists, records, settings and document builders. Resize, collapse and move through each example with the keyboard.">
    <InUse>
      <Section title="A renewal order form" lede="Choose a signer, insert a field by click or drag, remove fields, and collapse the rails. All surfaces are library parts."><Specimen wide caption="Corsac document workspace"><BuilderDemo /></Specimen></Section>
    </InUse>
    <Section title="SplitPane" lede="Two panes side by side with a handle between them, such as an inbox and the open conversation. The handle remembers its width and moves with the arrow keys.">
      <Specimen wide caption="Inbox and conversation, stored width and collapse"><Inbox suffix="inbox" /></Specimen>
      <Specimen wide caption="Resizable pane at the end"><Inbox suffix="end" side="end" /></Specimen>
      <Specimen wide caption="Initially collapsed, expand from its icon"><Inbox suffix="collapsed" collapsed /></Specimen>
      <Specimen caption="Narrow: both panes remain reachable"><Narrow><Inbox suffix="narrow" collapsed /></Narrow></Specimen>
    </Section>
    <Section title="ListPane" lede="The head of a list pane: its title, a count, optional tabs and an action."><div className="sr-grid">
      <Specimen caption="Count and action"><ListPane title="Upcoming meetings" count={6} actions={<Button size="xs" aria-label="Add meeting"><Icon name="plus" /></Button>}><CardBody>Product weekly, tomorrow at 10:00.</CardBody></ListPane></Specimen>
      <Specimen caption="Empty list"><ListPane title="Archived conversations" count={0}><CardBody>Resolved conversations you archive appear here.</CardBody></ListPane></Specimen>
      <Specimen caption="Long title in a narrow pane"><Narrow><ListPane title="Meetings shared with customer partnerships" count={17}><CardBody>Engineering handover, Friday at 09:30.</CardBody></ListPane></Narrow></Specimen>
    </div></Section>
    <Section title="SettingsLayout" lede="A settings area with its sections listed beside the form. Below 1280px the list moves above the form.">
      <Specimen wide caption="Workspace settings, section navigation and save action"><SettingsDemo id="settings-wide" /></Specimen>
      <Specimen caption="Menu above a narrow form"><Narrow><SettingsDemo id="settings-narrow" /></Narrow></Specimen>
    </Section>
    <Section title="SettingsSection" lede="One section of settings, with its icon, its title, a line on what it is for and its own actions."><div className="sr-grid">
      <Specimen caption="Section with its own action"><SettingsSection title="Allowed senders" icon={<Icon name="lock" />} description="Decide who can start a conversation." actions={<Button size="sm">Add domain</Button>}><SettingsGroup><SettingsRow label="Northwind" hint="northwind.example" control={<Chip tone="success">Verified</Chip>} /></SettingsGroup></SettingsSection></Specimen>
      <Specimen caption="Long purpose and wrapping actions"><Narrow><SettingsSection title="Customer handover preferences" icon={<Icon name="users" />} description="Choose how customer notes travel between teams when ownership of a conversation changes." actions={<Button size="sm">Review preferences</Button>}><p className="fx-form-hint">Only the receiving team is notified.</p></SettingsSection></Narrow></Specimen>
    </div></Section>
    <Section title="DetailLayout" lede="A record with a column of cards beside it, such as a deal's facts and people. The column follows the record on a narrow screen. When the aside's one card names itself, asideTitleHidden keeps the title as the aside's heading and accessible name without drawing it twice.">
      <Specimen wide caption="Meeting summary and next steps"><DetailDemo /></Specimen><Specimen caption="Narrow record, details below"><Narrow><DetailDemo /></Narrow></Specimen>
      <Specimen wide caption="Aside title hidden: the Speakers card carries its own header and count"><TranscriptDetail /></Specimen>
    </Section>
    <Section title="Workspace" lede="A builder's working space: a palette on one side, the canvas in the middle and an inspector on the other. Each pane head holds its title, a count and its own actions on one row, with the fold button at its end. Either side can fold away to its icon.">
      <Specimen wide caption="Both rails initially collapsed"><BuilderDemo collapsed /></Specimen><Specimen caption="Narrow builder, regions stacked"><Narrow><BuilderDemo /></Narrow></Specimen>
      <Specimen wide caption="Filling a 360px frame, each pane scrolling on its own"><FilledWorkspace /></Specimen><Specimen caption="Narrow: one pane at a time under a switch"><Narrow><FilledWorkspace /></Narrow></Specimen>
    </Section>
    <Section title="PaletteItem" lede="Something people add to a canvas, such as a signature field. A click or Enter adds it; dragging is an extra way, never the only one."><div className="sr-grid">
      {["rest", "hover", "focus", "pressed"].map((state, index) => <Specimen key={state} caption={state}><Force state={state === "rest" ? undefined : state}><PaletteItem label={["Signature", "Initials", "Date", "Company name"][index]!} icon={<Icon name={(["signature", "pen-line", "calendar", "building"] as const)[index]!} />} onInsert={() => setInsertions(n => n + 1)} /></Force></Specimen>)}
      <Specimen caption="Disabled"><PaletteItem label="Locked field" disabled icon={<Icon name="lock" />} onInsert={() => setInsertions(n => n + 1)} /></Specimen>
      {sizes.map(size => <Specimen key={size} caption={`Size: ${size}`}><PaletteItem size={size} label={`${size === "xs" ? "Email" : size === "sm" ? "Text" : size === "touch" ? "Attachment" : "Checkbox"}`} icon={<Icon name={size === "xs" ? "mail" : size === "sm" ? "type" : size === "touch" ? "paperclip" : "square-check-big"} />} onInsert={() => setInsertions(n => n + 1)} /></Specimen>)}
      <Specimen caption="Long label keeps a single line"><Narrow><PaletteItem label="Registered organisation name for the counterparty" onInsert={() => setInsertions(n => n + 1)} /></Narrow></Specimen>
    </div><p className="fx-form-hint" role="status">Fields inserted in the specimens: {insertions}</p></Section>
    <Section title="OptionList" lede="A short list where one option is chosen, such as the signer you are placing fields for. The choice is drawn in ink, so it is never mistaken for a signer's colour."><div className="sr-grid">
      <Specimen caption="Uncontrolled, selected"><OptionList label="Choose a signer" items={signers} defaultValue="priya" /></Specimen>
      {["hover", "focus", "pressed"].map(state => <Specimen key={state} caption={`Selected and ${state}`}><Force state={state} target={state === "focus" ? ".fx-option-list" : ".fx-builder-option"}><OptionList label={`Signer ${state}`} items={signers} defaultValue="priya" /></Force></Specimen>)}
      <Specimen caption="Disabled choice"><OptionList label="Recipient availability" items={[...signers, { value: "dana", label: "Dana Whitfield", hint: "Already signed", disabled: true }]} defaultValue="tobias" /></Specimen>
      <Specimen caption="Disabled list"><OptionList label="Signers while sending" disabled items={signers} defaultValue="priya" /></Specimen>
      <Specimen caption="Read-only"><OptionList label="Signed recipients" readOnly items={signers} defaultValue="tobias" /></Specimen>
      <Specimen caption="Invalid"><OptionList label="Signer required" aria-invalid="true" aria-describedby="signer-error" items={signers} /><p id="signer-error" className="fx-form-error">Choose a signer before placing a field.</p></Specimen>
      <Specimen caption="Empty"><OptionList label="New document signers" items={[]} empty="Add a recipient to start placing fields." /></Specimen>
      <Specimen caption="Loading"><OptionList label="Loading address book" aria-busy="true" disabled items={[]} empty="Loading recipients…" /></Specimen>
      {sizes.map(size => <Specimen key={size} caption={`Size: ${size}`}><OptionList label={`Recipients ${size}`} size={size} items={signers} defaultValue="tobias" /></Specimen>)}
      <Specimen caption="Long names and many items"><Narrow><OptionList label="Regional contacts" items={Array.from({ length: 14 }, (_, i) => ({ value: String(i), label: `Northwind regional signing representative ${i + 1}`, hint: `${i + 1} fields` }))} defaultValue="0" /></Narrow></Specimen>
      <Specimen caption="Posts a value and resets"><form className="sr-stack"><OptionList label="Default recipient" name="recipient" items={signers} defaultValue="priya" /><Button type="reset">Reset recipient</Button></form></Specimen>
    </div></Section>
    <Section title="SignerTile" lede="A signer in a builder: their face and name, the fields they have on the document as tags in their colour, and an ink edge while fields are being placed for them. Ink, because their colour already says who they are."><div className="sr-grid">
      <Specimen caption="Chosen, with fields"><SignerTile name="Priya Raman" detail="p.raman@lumenworks.example" hue="bronze" chosen fields={signerFields} actions={<IconButtonRemove name="Priya Raman" />} /></Specimen>
      <Specimen caption="Not chosen"><SignerTile name="Tobias Kerr" detail="t.kerr@northwind.example" hue="azure" fields={[{ label: "Text", icon: <Icon name="text-cursor-input" /> }, { label: "2 Signature", icon: <Icon name="signature" /> }]} actions={<IconButtonRemove name="Tobias Kerr" />} /></Specimen>
      <Specimen caption="No fields yet"><SignerTile name="Marcus Ellery" detail="m.ellery@northwind.example" hue="jade" actions={<IconButtonRemove name="Marcus Ellery" />} /></Specimen>
      <Specimen caption="Long name and email, narrow"><Narrow><div style={{ maxWidth: 240 }}><SignerTile name="Samuel Achterberg-Lindqvist" detail="samuel.achterberg-lindqvist@harborlytics.example" hue="rose" chosen fields={signerFields} actions={<IconButtonRemove name="Samuel Achterberg-Lindqvist" />} /></div></Narrow></Specimen>
    </div></Section>
    <Section title="PaneHandle" lede="The drag edge between two panes, under SplitPane and the rail: a separator that resizes by pointer or arrow keys, writes the width to a CSS variable and remembers it under its storageKey. SplitPane draws one for you; place a PaneHandle only for a pane SplitPane does not draw.">
      <Specimen wide caption="Drag the edge, or focus it and use the arrows"><Preview of="PaneHandle/PaneHandle" /></Specimen>
    </Section>
  </Page>;
}
