import { useState, type ReactNode, type ComponentProps } from "react";
import { Button, Card, Chip } from "@brand/react/controls";
import type { ControlSize } from "@brand/react/vocabulary";
import { CardBody, CardFooter, CardHeader } from "@brand/react/Card";
import { Facts } from "@brand/react/Frame";
import { ButtonGroup, SplitButton } from "@brand/react/ButtonGroup";
import { InlineEdit } from "@brand/react/InlineEdit";
import { PinInput } from "@brand/react/PinInput";
import { Keypad, type KeypadKey } from "@brand/react/Keypad";
import { ViewSwitcher } from "@brand/react/ViewSwitcher";
import { MenuItem } from "@brand/react/Popover";
import { SearchInput } from "@brand/react/inputs";
import { FilterMenu } from "@brand/react/Filter";
import { ToolbarBand } from "@brand/react/ToolbarBand";
import { Table, THead, TBody, Tr, Th, Td } from "@brand/react/Table";
import { Icon } from "@brand/react/icons";
import { Force, InUse, Page, Section, Specimen } from "../kit";

const sizes: ControlSize[] = ["touch", "default", "sm", "xs"];
const views = [
  { value: "board", label: "Board", icon: <Icon name="board" /> },
  { value: "table", label: "Table", icon: <Icon name="table" /> },
  { value: "cards", label: "Cards", icon: <Icon name="cards" /> },
];
const keep = () => {};
const formatAmount = (value: string) => new Intl.NumberFormat("en-GB", { style: "currency", currency: "GBP", maximumFractionDigits: 0 }).format(Number(value));
function Grid({ children }: { children: ReactNode }) { return <div className="sr-grid">{children}</div>; }
function Send({ variant = "primary", ...props }: Omit<ComponentProps<typeof SplitButton>, "label" | "menu">) {
  const [notice, setNotice] = useState("");
  return <div className="sr-stack"><SplitButton {...props} variant={variant} label="Send" onClick={() => setNotice("Invitation sent to Priya.")} menu={<><MenuItem onSelect={() => setNotice("Invitation scheduled for tomorrow morning.")}>Send later</MenuItem><MenuItem onSelect={() => setNotice("Test invitation sent to you.")}>Send a test</MenuItem></>} /><span role="status" className="fx-hint">{notice}</span></div>;
}
/** Attached actions: each button does its own thing, and none of them is a selection. */
function ActionSet({ size = "default", disabled = false }: { size?: ControlSize; disabled?: boolean }) {
  const [notice, setNotice] = useState("");
  return <div className="sr-stack"><ButtonGroup label="Opportunity actions" size={size}>
    <Button type="button" disabled={disabled} onClick={() => setNotice("Moved to Scoping.")}>Move to Scoping</Button>
    <Button type="button" disabled={disabled} onClick={() => setNotice("A follow-up task was added.")}>Add task</Button>
  </ButtonGroup><span role="status" className="fx-hint">{notice}</span></div>;
}
/** A toggle may sit among the actions: it keeps its own action and shows its state with aria-pressed. */
function WatchSet({ defaultWatching = true }: { defaultWatching?: boolean }) {
  const [watching, setWatching] = useState(defaultWatching);
  const [notice, setNotice] = useState("");
  return <div className="sr-stack"><ButtonGroup label="Deal actions">
    <Button type="button" onClick={() => setNotice("A follow-up task was added.")}>Add task</Button>
    <Button type="button" onClick={() => setNotice("Call logged.")}>Log call</Button>
    <Button type="button" aria-pressed={watching} onClick={() => { setWatching(!watching); setNotice(watching ? "You no longer watch this deal." : "You now watch this deal."); }}><Icon name="eye" />Watch</Button>
  </ButtonGroup><span role="status" className="fx-hint">{notice}</span></div>;
}
function PinForm() {
  const [complete, setComplete] = useState(false);
  const [posted, setPosted] = useState("");
  return <form className="sr-stack" onReset={() => setComplete(false)} onSubmit={event => { event.preventDefault(); setPosted(`Code received: ${new FormData(event.currentTarget).get("code")}`); }}>
    <PinInput label="Code from your invitation" name="code" required onValueChange={() => setComplete(false)} onComplete={() => setComplete(true)} />
    <div className="sr-row"><Button type="submit" variant="primary" disabled={!complete}>Verify invitation</Button><Button type="reset">Clear</Button></div>
    <span role="status" className="fx-hint">{posted || (complete ? "All six digits entered. Ready to verify." : "Paste or type the six digits from your invitation.")}</span>
  </form>;
}
function ToneKeypad() {
  const [sent, setSent] = useState<KeypadKey[]>([]);
  return <Keypad onKey={key => setSent(keys => [...keys, key].slice(-12))} keyLabel={key => `Send digit ${key}`} readout={sent.length ? `Sent ${sent.join(" ")}` : "Tones go to the call as you press them."} />;
}
function OpportunityExample() {
  const [view, setView] = useState("board");
  const [query, setQuery] = useState("");
  const [name, setName] = useState("Pearl Textiles");
  const [amount, setAmount] = useState("60000");
  const [stage, setStage] = useState("Qualified");
  const [filters, setFilters] = useState<Record<string, string>>({ stage: "", owner: "Dana Reyes,Tom Okafor" });
  const [notice, setNotice] = useState("");
  const matches = name.toLowerCase().includes(query.toLowerCase()) && (!filters.stage || filters.stage === stage);
  return <div className="sr-stack">
    <ToolbarBand label="Opportunity filters and view"><div style={{ flex: "1 1 220px" }}><SearchInput aria-label="Search opportunities" placeholder="Search opportunities" value={query} onValueChange={setQuery} /></div><FilterMenu value={filters} onValueChange={setFilters} facets={[{ name: "stage", label: "Stage", options: ["Qualified", "Scoping", "Proposal"] }, { name: "owner", label: "Owner", multiple: true, options: ["Dana Reyes", "Tom Okafor", "Priya Raman"] }]} /><div style={{ flex: "1 1 240px" }}><ViewSwitcher views={views} value={view} onValueChange={setView} storageKey="den-showroom-opportunity-view" /></div></ToolbarBand>
    {matches && view === "table" ? <Table caption="Open opportunities" stack><THead><Tr><Th>Company</Th><Th>Amount</Th><Th>Stage</Th></Tr></THead><TBody><Tr><Td><InlineEdit label="Company in table" cell value={name} onValueChange={setName} onSave={keep} /></Td><Td><InlineEdit label="Value in table" cell kind="number" format={formatAmount} value={amount} onValueChange={setAmount} onSave={keep} /></Td><Td><Chip>{stage}</Chip></Td></Tr></TBody></Table> : matches ? <Card>
      <CardHeader aside={<Chip>{stage}</Chip>}>
        <InlineEdit label="Company" variant="title" value={name} onValueChange={setName} onSave={keep} validate={value => value.trim() ? undefined : "Enter a company name."} />
      </CardHeader>
      <CardBody><Facts items={[
        { label: "Amount", value: <InlineEdit label="Deal amount" kind="number" format={formatAmount} value={amount} onValueChange={setAmount} onSave={keep} /> },
        { label: "Close date", value: <time dateTime="2026-11-27">27 Nov 2026</time> },
        { label: "Next step", value: <InlineEdit label="Next step" defaultValue="Review the prototype audit with the delivery team." kind="textarea" onSave={keep} /> },
      ]} /></CardBody>
      <CardFooter><div className="sr-row"><SplitButton label="Send proposal" size="default" onClick={() => setNotice(`Proposal sent to ${name}.`)} menu={<><MenuItem onSelect={() => setNotice("Proposal scheduled for Monday.")}>Send later</MenuItem><MenuItem onSelect={() => setNotice("Test proposal sent to you.")}>Send a test</MenuItem></>} /><ButtonGroup label="Move opportunity" size="default"><Button type="button" onClick={() => { setStage("Scoping"); setNotice("Opportunity moved to Scoping."); }}>Move to Scoping</Button><Button type="button" onClick={() => setNotice("A follow-up task was added.")}>Add task</Button></ButtonGroup></div></CardFooter>
    </Card> : <p className="fx-hint">No opportunities match this search.</p>}
    <p role="status" className="fx-hint">{notice}</p>
  </div>;
}

export function ControlsKitPage() {
  return <Page title="More controls" lede="Actions that belong together, values edited where they live, invitation codes and a choice of view.">
    <InUse>
      <Section title="An opportunity in progress" lede="Fennec's pipeline toolbar and deal actions. Search the company, switch the view, edit the amount and send the next proposal."><OpportunityExample /></Section>
    </InUse>
    <Section title="ButtonGroup" lede="Related actions joined into one control, such as moving a deal or adding a task. Each button keeps its own action; a toggle among them shows its state with aria-pressed. To pick one of a few values, use Segmented instead.">
      <Grid>{sizes.map(size => <Specimen key={size} caption={`Size: ${size}`}><ActionSet size={size} /></Specimen>)}
        {["hover", "focus", "pressed"].map(state => <Specimen key={state} caption={`First action: ${state}`}><Force state={state}><ActionSet /></Force></Specimen>)}
        <Specimen caption="With a toggle, pressed"><WatchSet /></Specimen>
        <Specimen caption="With a toggle, not pressed"><WatchSet defaultWatching={false} /></Specimen>
        <Specimen caption="Disabled"><ActionSet disabled /></Specimen>
        <Specimen caption="Narrow action row"><div className="sr-row" style={{ width: "100%", maxWidth: 240 }}><Button type="button">Export opportunities</Button><ButtonGroup label="Opportunity actions" size="sm"><Button type="button">Add task</Button><Button type="button">Log call</Button></ButtonGroup></div></Specimen>
      </Grid>
    </Section>
    <Section title="SplitButton" lede="A main action with a menu of alternatives beside it, such as sending a proposal now or scheduling it.">
      <Grid>{(["primary", "secondary", "ghost"] as const).map(variant => <Specimen key={variant} caption={variant}><Send variant={variant} /></Specimen>)}
        {sizes.map(size => <Specimen key={size} caption={`Size: ${size}`}><Send size={size} /></Specimen>)}
        {["hover", "focus", "pressed"].map(state => <Specimen key={state} caption={`Menu trigger: ${state}`}><Force state={state} target=".fx-split-trigger"><Send /></Force></Specimen>)}
        <Specimen caption="Disabled"><Send disabled /></Specimen><Specimen caption="Action unavailable"><Send actionDisabled /></Specimen><Specimen caption="Alternatives unavailable"><Send menuDisabled /></Specimen><Specimen caption="Sending"><Send loading /></Specimen>
        <Specimen caption="Long action"><SplitButton label="Send the revised agreement" size="sm" onClick={keep} menu={<MenuItem>Send a test agreement</MenuItem>} /></Specimen>
        <Specimen caption="With a glyph"><SplitButton label="Enhance" variant="secondary" leading={<Icon name="sparkles" />} onClick={keep} menu={<MenuItem>Enhance as sales notes</MenuItem>} /></Specimen>
      </Grid>
    </Section>
    <Section title="InlineEdit" lede="Edits a value where it is shown, such as a deal amount, without opening a form. Enter saves and Escape cancels; a refused value keeps your draft.">
      <Grid>
        <Specimen caption="Text"><InlineEdit label="Opportunity name" defaultValue="Tidewater production sprint" onSave={keep} /></Specimen>
        <Specimen caption="Empty"><InlineEdit label="Purchase order" placeholder="Add a purchase order" onSave={keep} /></Specimen>
        <Specimen caption="Paragraph"><InlineEdit label="Handover note" kind="textarea" defaultValue={"Confirm the pilot dates with the account team.\nShare the audit before the call."} onSave={keep} /></Specimen>
        <Specimen caption="Amount"><InlineEdit label="Contract value" kind="number" format={formatAmount} defaultValue="54000" onSave={keep} /></Specimen>
        <Specimen caption="Open field"><InlineEdit label="Reference" defaultValue="AUD-2026-018" onSave={keep} defaultEditing /></Specimen>
        <Specimen caption="Required value"><InlineEdit label="Project title" defaultValue="Gulf Auto Parts audit" onSave={keep} validate={value => value.trim() ? undefined : "Enter a project title."} /></Specimen>
        <Specimen caption="Refused save, try editing"><InlineEdit label="Approved quote" defaultValue="Q-1084" onSave={() => ({ error: "This quote is approved. Create a revision to change its reference." })} /></Specimen>
        <Specimen caption="Slow save, try editing"><InlineEdit label="Delivery note" defaultValue="Include the onboarding guide" onSave={() => new Promise(resolve => setTimeout(resolve, 1800))} /></Specimen>
        <Specimen caption="Disabled"><InlineEdit label="Archived deal" defaultValue="Verde rollout" disabled onSave={keep} /></Specimen>
        <Specimen caption="Read-only"><InlineEdit label="Signed agreement" defaultValue="SA-4402" readOnly onSave={keep} /></Specimen>
        {sizes.map(size => <Specimen key={size} caption={`Cell: ${size}`}><InlineEdit label={`${size} amount`} defaultValue="29000" kind="number" format={formatAmount} cell size={size} onSave={keep} /></Specimen>)}
        {["hover", "focus", "pressed"].map(state => <Specimen key={state} caption={`Read view: ${state}`}><Force state={state} target=".fx-inline-read"><InlineEdit label="Account" defaultValue="Vltava Labs" onSave={keep} /></Force></Specimen>)}
        <Specimen caption="Long value in a narrow cell"><div style={{ width: "100%", maxWidth: 240 }}><InlineEdit label="Workstream" defaultValue="Renewal and expansion across the northern distribution centres" cell onSave={keep} /></div></Specimen>
      </Grid>
    </Section>
    <Section title="PinInput" lede="A one-time code typed into separate boxes, such as an invitation code. Pasting the code fills every box.">
      <Grid>{sizes.map(size => <Specimen key={size} caption={`Size: ${size}`}><PinInput label={`${size} verification code`} size={size} defaultValue="12" /></Specimen>)}
        {["hover", "focus", "pressed"].map(state => <Specimen key={state} caption={state}><Force state={state} target=".fx-pin-digit"><PinInput label={`${state} code`} /></Force></Specimen>)}
        <Specimen caption="Four-digit masked PIN"><PinInput label="Access PIN" length={4} masked defaultValue="2048" /></Specimen>
        <Specimen caption="Invalid"><PinInput defaultValue="730015" invalid error="This code has expired. Request a new invitation code." /></Specimen>
        <Specimen caption="Disabled"><PinInput disabled defaultValue="123" /></Specimen><Specimen caption="Read-only"><PinInput readOnly defaultValue="850132" /></Specimen>
        <Specimen caption="Narrow, eight digits"><div style={{ width: "100%", maxWidth: 240 }}><PinInput length={8} label="Recovery code" /></div></Specimen>
        <Specimen caption="A working invitation form" wide><PinForm /></Specimen>
      </Grid>
    </Section>
    <Section title="Keypad" lede="A phone's twelve keys, such as tones on a live call or a dial-in code typed by touch. It holds no value: each press reaches the caller, who sends the tone or adds the digit to a field.">
      <Grid>
        <Specimen caption="Tones on a call, with what was sent" wide><ToneKeypad /></Specimen>
        <Specimen caption="Letters under the digits"><Keypad onKey={keep} letters label="Dial by name" /></Specimen>
        {sizes.map(size => <Specimen key={size} caption={`Size: ${size}`}><Keypad onKey={keep} size={size} label={`${size} keypad`} /></Specimen>)}
        {["hover", "focus", "pressed"].map(state => <Specimen key={state} caption={state}><Force state={state} target=".fx-keypad-key"><Keypad onKey={keep} label={`${state} keypad`} /></Force></Specimen>)}
        <Specimen caption="Disabled while the call connects"><Keypad onKey={keep} disabled label="Keypad, connecting" /></Specimen>
        <Specimen caption="In a 180px frame"><div style={{ width: "100%", maxWidth: 180 }}><Keypad onKey={keep} label="Narrow keypad" /></div></Specimen>
      </Grid>
    </Section>
    <Section title="ViewSwitcher" lede="Switches how a list is shown, such as a board, a table or cards, and remembers the choice. A view in the address wins over the remembered one.">
      <Grid>
        <Specimen caption="Full labels" wide><ViewSwitcher views={views} defaultValue="board" /></Specimen>
        <Specimen caption="Remembered choice"><ViewSwitcher views={views} storageKey="den-showroom-remaining-view" /></Specimen>
        <Specimen caption="Navigation links"><ViewSwitcher views={views.map(view => ({ ...view, href: `?view=${view.value}#/controls-kit` }))} value={new URLSearchParams(window.location.search).get("view") ?? "table"} /></Specimen>
        {sizes.map(size => <Specimen key={size} caption={`Size: ${size}`}><ViewSwitcher views={views} size={size} defaultValue="cards" /></Specimen>)}
        {["hover", "focus", "pressed"].map(state => <Specimen key={state} caption={`Current view: ${state}`}><Force state={state} target=".fx-seg-item"><ViewSwitcher views={views} /></Force></Specimen>)}
        <Specimen caption="Icons in a 220px frame"><div style={{ width: "100%", maxWidth: 220 }}><ViewSwitcher views={views} /></div></Specimen>
        <Specimen caption="Long names" wide><ViewSwitcher views={[{ value: "team", label: "All team opportunities", icon: <Icon name="users" /> }, { value: "mine", label: "Opportunities assigned to me", icon: <Icon name="user" /> }]} /></Specimen>
      </Grid>
    </Section>
  </Page>;
}
