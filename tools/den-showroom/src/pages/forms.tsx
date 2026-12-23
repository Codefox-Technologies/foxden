import { useState, type ReactNode } from "react";
import { Button } from "@brand/react/controls";
import { Field, Fieldset, FormSection, FormActions, FormGrid } from "@brand/react/Form";
import { Input, SearchInput, PasswordInput, NumberInput, Textarea } from "@brand/react/inputs";
import { Checkbox, CheckboxGroup, Radio, RadioGroup, RadioCards, Switch } from "@brand/react/Choice";
import type { ControlSize } from "@brand/react/vocabulary";
import { Kbd } from "@brand/react/Kbd";
import { Link } from "@brand/react/Link";
import { Icon } from "@brand/react/icons";
import { Spinner, VisuallyHidden } from "@brand/react/Spinner";
import { useConfirm } from "@brand/react/Dialog";
import { Force, InUse, Page, Section, Specimen } from "../kit";
import { Preview } from "../examples";

const sizes: ControlSize[] = ["touch", "default", "sm", "xs"];
const options = [
  { value: "weekly", label: "Weekly digest", description: "A summary every Monday morning." },
  { value: "daily", label: "Daily summary", description: "Only on days when something changes." },
  { value: "off", label: "No digest", description: "Keep updates inside your workspace." },
];
const plans = [
  { value: "team", title: "Team", description: "One shared space for your team's work." },
  { value: "organisation", title: "Organisation", description: "Separate workspaces with central administration." },
];
const longLabel = "Include responses from every workspace I belong to, including archived projects and work shared with external collaborators";

function Grid({ children }: { children: ReactNode }) { return <div className="sr-grid">{children}</div>; }
function Money() { return <span aria-hidden="true">£</span>; }
function InputStates({ kind }: { kind: "input" | "search" | "password" | "number" }) {
  const Control = kind === "search" ? SearchInput : kind === "password" ? PasswordInput : kind === "number" ? NumberInput : Input;
  const name = kind === "search" ? "Search workspaces" : kind === "password" ? "Account password" : kind === "number" ? "Retention period" : "Workspace name";
  const value = kind === "number" ? "30" : kind === "password" ? "example-password" : kind === "search" ? "" : "Northwind studio";
  const extra = kind === "number" ? { min: 0, max: 365, step: 0.5, unit: "days" } : kind === "input" ? { clearable: true } : {};
  return <Grid>
    {["Rest", "Hover", "Focus"].map(state => <Specimen key={state} caption={state}><Field label={name}><Force state={state === "Rest" ? undefined : state.toLowerCase()}><Control aria-label={name} defaultValue={value} {...extra} /></Force></Field></Specimen>)}
    {["hover", "focus", "pressed"].map(state => <Specimen key={`action-${state}`} caption={`Action: ${state}`}><Field label={name}><Force state={state} target={kind === "number" ? ".fx-number-step" : ".fx-input-action"}><Control aria-label={name} defaultValue={value || "Annual review"} {...extra} /></Force></Field></Specimen>)}
    <Specimen caption="Disabled"><Field label={name} disabled><Control defaultValue={value || "Annual review"} {...extra} /></Field></Specimen>
    <Specimen caption="Read-only"><Field label={name}><Control defaultValue={value || "Annual review"} readOnly {...extra} /></Field></Specimen>
    <Specimen caption="Invalid, with error"><Field label={name} error={kind === "number" ? "Choose a period between 0 and 365 days." : "Review this value before saving."}><Control defaultValue={value} {...extra} /></Field></Specimen>
    <Specimen caption="Hint and optional"><Field label={name} hint="Only people in this workspace can see this." optional><Control defaultValue={value} {...extra} /></Field></Specimen>
    <Specimen caption="Long label"><Field label="The workspace name that people see on invitations and in their list of shared workspaces"><Control defaultValue={value} {...extra} /></Field></Specimen>
    {sizes.map(size => <Specimen key={size} caption={`Size: ${size}`}><Field label={name}><Control size={size} defaultValue={value} {...extra} /></Field></Specimen>)}
  </Grid>;
}
function ChoiceStates({ kind }: { kind: "checkbox" | "radio" | "switch" }) {
  const Control = kind === "radio" ? Radio : kind === "switch" ? Switch : Checkbox;
  return <Grid>
    {["Rest", "Hover", "Focus", "Pressed"].map(state => <Specimen key={state} caption={state}><Force state={state === "Rest" ? undefined : state.toLowerCase()}><Control label="Email notifications" description="Replies and mentions, sent as they happen." /></Force></Specimen>)}
    <Specimen caption="Checked"><Control label="Email notifications" defaultChecked /></Specimen>
    <Specimen caption="Checked and focused"><Force state="focus"><Control label="Email notifications" defaultChecked /></Force></Specimen>
    <Specimen caption="Checked, pressed"><Force state="pressed"><Control label="Email notifications" defaultChecked /></Force></Specimen>
    {kind === "checkbox" && <Specimen caption="Indeterminate"><Checkbox label="All workspaces" indeterminate /></Specimen>}
    {kind === "checkbox" && <Specimen caption="Round, to mark something done"><Checkbox round label="Send the quote" /><Checkbox round label="Book the room" defaultChecked /></Specimen>}
    <Specimen caption="Disabled"><Control label="Email notifications" disabled /><Control label="Weekly digest" defaultChecked disabled /></Specimen>
    <Specimen caption="Read-only"><Control label="Managed by your organisation" defaultChecked readOnly /></Specimen>
    <Specimen caption="Invalid, with error"><Field label="Consent" error="Confirm before continuing."><Control label="I have permission to invite these people" /></Field></Specimen>
    <Specimen caption="Long label"><Control label={longLabel} description="You can change this at any time." /></Specimen>
    {sizes.map(size => <Specimen key={size} caption={`Size: ${size}`}><Control size={size} label="Email notifications" defaultChecked /></Specimen>)}
    {kind === "switch" && <Specimen caption="Label on the left"><Switch label="Email notifications" labelPosition="left" description="Keep important updates close." defaultChecked /></Specimen>}
  </Grid>;
}

function FormBehaviour() {
  const [value, setValue] = useState("Mutual NDA, Lumenworks");
  const [plan, setPlan] = useState("team");
  const [changes, setChanges] = useState(0);
  const [result, setResult] = useState("");
  return <form id="form-behaviour" className="sr-stack" onSubmit={event => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const channels = data.getAll("included").join(" and ") || "no channel";
    setResult(`Reminders for ${data.get("controlled")} go out after ${data.get("number")} days, by ${channels}.`);
  }}>
    <Field label="Document name"><Input name="controlled" value={value} onValueChange={setValue} onChange={() => setChanges(n => n + 1)} clearable /></Field>
    <Field label="Signer's company"><Input name="uncontrolled" defaultValue="Lumenworks" clearable /></Field>
    <Field label="Reminder after, in days"><NumberInput name="number" defaultValue="5" min={0} max={10} step={0.5} /></Field>
    <Field label="Signers" hint="Set by the signing order."><NumberInput value="5" onValueChange={() => {}} min={0} max={10} /></Field>
    <RadioGroup legend="Billing plan" name="controlled-plan" value={plan} onValueChange={setPlan} options={plans} />
    <CheckboxGroup legend="Send reminders by" name="included" defaultValue={["email"]} options={[{ value: "email", label: "Email" }, { value: "inbox", label: "Inbox" }]} />
    <span hidden data-change-count={changes} />
    <div className="sr-row"><Button type="reset">Reset form</Button><Button type="submit">Save reminders</Button></div>
    <output className="fx-form-hint" aria-live="polite">{result}</output>
  </form>;
}

function WorkspaceSettings() {
  const [submitted, setSubmitted] = useState<string>();
  const confirm = useConfirm();
  return <form id="workspace-settings-form" onSubmit={event => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    setSubmitted(`${data.get("name")} is saved on the ${plans.find(option => option.value === data.get("plan"))?.title ?? "Team"} plan.`);
  }}>
    <FormSection title="Workspace profile" description="Give your shared space a name and a little context.">
      <Field label="Workspace name" required hint="Shown on invitations and in the workspace picker."><Input name="name" defaultValue="Northwind studio" clearable /></Field>
      <Field label="Workspace URL" required hint="Use lower-case letters, numbers and hyphens."><Input name="slug" leading="codefox.ai/" defaultValue="northwind" pattern="[a-z0-9-]+" /></Field>
      <Field label="Description" optional><Textarea name="description" autoGrow rows={3} maxRows={6} maxLength={500} showCount defaultValue="A shared home for our team's projects, conversations and documents." /></Field>
      <Field label="Time zone" hint="Used for reminders and scheduled summaries."><select className="fx-select" name="timezone" defaultValue="Europe/London"><option value="Europe/London">London (Europe/London)</option><option value="Europe/Paris">Paris (Europe/Paris)</option><option value="America/New_York">New York (America/New_York)</option></select></Field>
    </FormSection>
    <FormSection title="Notifications" description="Choose which updates reach your inbox.">
      <Switch name="replies" value="yes" label="Replies and mentions" description="An email when someone needs your attention." defaultChecked labelPosition="left" />
      <Switch name="digest" value="yes" label="Weekly digest" description="A summary of activity each Monday morning." labelPosition="left" />
    </FormSection>
    <FormSection title="Workspace plan" description="Choose how your team works together.">
      <RadioCards legend="Plan" name="plan" options={plans} defaultValue="team" />
    </FormSection>
    <FormSection title="Danger zone" description="Archive a workspace when its work is finished.">
      <p className="fx-form-hint">Archiving removes Northwind studio from the workspace picker. Its documents stay available to administrators.</p>
      <div><Button type="button" variant="danger" onClick={async () => {
        if (await confirm({ title: "Archive Northwind studio?", message: "Northwind studio will leave the workspace picker. Administrators can still read its documents and restore the workspace.", confirmLabel: "Archive workspace" })) setSubmitted("Northwind studio is archived. An administrator can restore it from Workspaces.");
      }}>Archive workspace</Button></div>
    </FormSection>
    <FormActions sticky><Button type="reset" onClick={() => setSubmitted(undefined)}>Reset changes</Button><Button type="submit" variant="primary">Save changes</Button></FormActions>
    {submitted && <output role="status" className="fx-form-hint">{submitted}</output>}
  </form>;
}

export function FormsPage() {
  const [query, setQuery] = useState("Northwind");
  const [channels, setChannels] = useState(["email"]);
  const [frequency, setFrequency] = useState("weekly");
  return <Page title="Form controls" lede="A considered foundation for everyday work. Native controls, clear labels and one focus ring, wearing the product you choose above.">
    <InUse>
      <Section title="Workspace settings" lede="Northwind studio's settings in one form: its profile, notifications, plan and archiving. Save checks the required fields first; Reset puts the saved values back."><WorkspaceSettings /></Section>
    </InUse>
    <Section title="Field" lede="Wraps one control with its label, hint and error, and connects them for screen readers. Put it around every field you build; an optional field says so in words.">
      <Grid>
        <Specimen caption="Required, with a hint"><Field label="Work email" required hint="We send your invitation here."><Input type="email" placeholder="you@example.com" /></Field></Specimen>
        <Specimen caption="Optional"><Field label="Team name" optional><Input placeholder="Design team" /></Field></Specimen>
        <Specimen caption="Invalid, focused"><Field label="Work email" error="Enter a complete email address."><Force state="focus"><Input type="email" defaultValue="priya@" /></Force></Field></Specimen>
        <Specimen caption="Disabled context"><Field label="Organisation" hint="Managed by your administrator." disabled><Input defaultValue="Northwind" /></Field></Specimen>
      </Grid>
    </Section>
    <Section title="Input" lede="A single-line field for names, addresses and short values. Put a unit or an icon inside it rather than beside it; the whole border takes focus.">
      <InputStates kind="input" />
      <Grid><Specimen caption="Leading and trailing text"><Field label="Budget"><Input leading={<Money />} trailing="per month" defaultValue="250" inputMode="decimal" /></Field></Specimen><Specimen caption="Empty"><Field label="Workspace name"><Input placeholder="Name your workspace" clearable /></Field></Specimen></Grid>
    </Section>
    <Section title="SearchInput" lede="The search field above a list, which the / key focuses from anywhere on the page. Use it when a list filters as you type.">
      <InputStates kind="search" />
      <Grid><Specimen caption="Controlled value and clear"><Field label="Find a workspace"><SearchInput value={query} onValueChange={setQuery} /></Field><p className="fx-form-hint">{query ? `Searching for ${query}` : "All workspaces"}</p></Specimen><Specimen caption="Loading"><Field label="Search documents"><SearchInput defaultValue="Quarterly review" loading /></Field></Specimen></Grid>
    </Section>
    <Section title="PasswordInput" lede="A password field with a Show password button, for signing in and setting a new password. Showing the text never submits the form."><InputStates kind="password" /></Section>
    <Section title="NumberInput" lede="A field for a quantity with a known range, such as reminder days or a retention period. The arrow keys step it, and the value settles inside its bounds when you leave the field.">
      <InputStates kind="number" />
      <Grid><Specimen caption="Decimal precision"><Field label="Hourly rate"><NumberInput leading={<Money />} defaultValue="45.50" step={0.01} min={0} max={1000} /></Field></Specimen><Specimen caption="Empty allowed"><Field label="Maximum responses" optional><NumberInput min={0} max={10000} placeholder="No limit" /></Field></Specimen></Grid>
    </Section>
    <Section title="Textarea" lede="A field for a paragraph: instructions, notes or a description. It can grow with its text and count characters against a limit.">
      <Grid>
        {["Rest", "Hover", "Focus"].map(state => <Specimen key={state} caption={state}><Field label="Description"><Force state={state === "Rest" ? undefined : state.toLowerCase()}><Textarea autoGrow rows={3} maxRows={6} defaultValue="A little context for your team." /></Force></Field></Specimen>)}
        <Specimen caption="Disabled"><Field label="Description" disabled><Textarea defaultValue="Managed by your organisation." /></Field></Specimen>
        <Specimen caption="Read-only"><Field label="Description"><Textarea readOnly defaultValue="A shared workspace for our team." /></Field></Specimen>
        <Specimen caption="Invalid"><Field label="Description" error="Remove the private access code before saving."><Textarea defaultValue="Access code: 1234" /></Field></Specimen>
        <Specimen caption="Hint and optional"><Field label="Description" hint="A sentence is enough to help people find their way." optional><Textarea autoGrow showCount maxLength={500} /></Field></Specimen>
        <Specimen caption="At 90 percent"><Field label="Short description"><Textarea showCount maxLength={100} defaultValue="A quarterly survey of Northwind customers about delivery times, returns and the help desk." /></Field></Specimen>
        <Specimen caption="Soft limit exceeded"><Field label="Summary"><Textarea showCount maxLength={100} softLimit defaultValue="Customers rated delivery highly but asked for faster refunds, clearer labels and weekend phone support, too." /></Field></Specimen>
        <Specimen caption="Long label"><Field label="A short description of the work your team does and who this workspace is for"><Textarea autoGrow rows={2} maxRows={4} showCount maxLength={500} defaultValue="This field grows as you write, then scrolls after four rows." /></Field></Specimen>
        <Specimen caption="Mono: pasted source"><Field label="Your HTML"><Textarea mono rows={4} spellCheck={false} defaultValue={'<table role="presentation">\n  <tr><td><strong>Opening hours</strong></td></tr>\n</table>'} /></Field></Specimen>
        {sizes.map(size => <Specimen key={size} caption={`Size: ${size}`}><Field label="Notes"><Textarea size={size} rows={2} placeholder="Add a note" /></Field></Specimen>)}
      </Grid>
    </Section>
    <Section title="Checkbox" lede="One yes or no choice whose label answers the question, such as emailing a signed copy. Use it for a setting that applies when the form is saved."><ChoiceStates kind="checkbox" /></Section>
    <Section title="CheckboxGroup" lede="Several independent choices under one question, such as which notifications to send. Each ticked option posts with the form under the group's name.">
      <Grid>
        <Specimen caption="Optional, named by Field"><Field label="Extra channels" optional hint="Only if you want additional updates."><CheckboxGroup options={[{ value: "email", label: "Email" }, { value: "inbox", label: "Inbox" }]} /></Field></Specimen>
        <Specimen caption="Controlled, vertical"><CheckboxGroup legend="Send updates through" name="channels" value={channels} onValueChange={setChannels} options={[{ value: "email", label: "Email" }, { value: "inbox", label: "In-app inbox" }]} /></Specimen>
        <Specimen caption="Uncontrolled, horizontal"><CheckboxGroup legend="Include" orientation="horizontal" defaultValue={["forms"]} options={[{ value: "forms", label: "Forms" }, { value: "documents", label: "Documents" }]} /></Specimen>
        <Specimen caption="Disabled"><CheckboxGroup legend="Managed channels" disabled defaultValue={["email"]} options={[{ value: "email", label: "Email" }, { value: "inbox", label: "Inbox" }]} /></Specimen>
        <Specimen caption="Error"><CheckboxGroup legend="Include at least one" error="Choose where to send updates." options={[{ value: "email", label: "Email" }, { value: "inbox", label: "Inbox" }]} /></Specimen>
        {sizes.map(size => <Specimen key={size} caption={`Size: ${size}`}><CheckboxGroup legend="Channels" size={size} defaultValue={["email"]} options={[{ value: "email", label: "Email" }, { value: "inbox", label: "Inbox" }]} /></Specimen>)}
        {["hover", "focus", "pressed"].map(state => <Specimen key={state} caption={`Checked, ${state}`}><Force state={state}><CheckboxGroup legend="Channels" defaultValue={["email"]} options={[{ value: "email", label: "Email" }, { value: "inbox", label: "Inbox" }]} /></Force></Specimen>)}
        <Specimen caption="Read-only"><CheckboxGroup legend="Managed channels" readOnly defaultValue={["email"]} options={[{ value: "email", label: "Email" }, { value: "inbox", label: "Inbox" }]} /></Specimen>
        <Specimen caption="Children and hint"><CheckboxGroup legend="Workspaces" hint="Choose all that apply." defaultValue={["studio"]}><Checkbox value="studio" label="Studio" /><Checkbox value="shared" label={longLabel} /></CheckboxGroup></Specimen>
      </Grid>
    </Section>
    <Section title="Radio" lede="One answer among several that exclude each other. Reach for RadioGroup, which names the set; a lone Radio is for layouts the group cannot draw."><ChoiceStates kind="radio" /></Section>
    <Section title="RadioGroup" lede="A question with two to five answers that exclude each other, all visible at once. The arrow keys move between the answers.">
      <Grid>
        <Specimen caption="Controlled"><RadioGroup legend="Digest frequency" value={frequency} onValueChange={setFrequency} options={options} /></Specimen>
        <Specimen caption="Horizontal"><RadioGroup legend="Layout" orientation="horizontal" defaultValue="list" options={[{ value: "list", label: "List" }, { value: "grid", label: "Grid" }]} /></Specimen>
        <Specimen caption="Disabled"><RadioGroup legend="Digest frequency" options={options} defaultValue="weekly" disabled /></Specimen>
        <Specimen caption="Read-only"><RadioGroup legend="Digest frequency" options={options} defaultValue="daily" readOnly /></Specimen>
        <Specimen caption="Invalid"><RadioGroup legend="Digest frequency" error="Choose how often to receive updates." options={options} /></Specimen>
        {sizes.map(size => <Specimen key={size} caption={`Size: ${size}`}><RadioGroup legend="Digest frequency" size={size} options={options} defaultValue="weekly" /></Specimen>)}
        {["hover", "focus", "pressed"].map(state => <Specimen key={state} caption={`Checked, ${state}`}><Force state={state}><RadioGroup legend="Digest frequency" options={options} defaultValue="weekly" /></Force></Specimen>)}
        <Specimen caption="Long label and hint"><RadioGroup legend="Visibility" hint="Choose who can read your work." options={[{ value: "all", label: longLabel }, { value: "me", label: "Only me" }]} /></Specimen>
        <Specimen caption="Children"><RadioGroup legend="Visibility" defaultValue="workspace"><Radio value="workspace" label="This workspace" /><Radio value="private" label="Only me" /></RadioGroup></Specimen>
      </Grid>
    </Section>
    <Section title="RadioCards" lede="RadioCards gives a consequential choice room for a description. Selection is the species wash and edge; focus is still a separate ring.">
      <Grid>
        <Specimen wide caption="Rest and selected"><RadioCards legend="Workspace plan" options={plans} defaultValue="team" /></Specimen>
        {["hover", "focus", "pressed"].map(state => <Specimen key={state} wide caption={`Selected, ${state}`}><Force state={state}><RadioCards legend="Workspace plan" options={plans} defaultValue="team" /></Force></Specimen>)}
        <Specimen wide caption="Disabled"><RadioCards legend="Workspace plan" options={plans} defaultValue="team" disabled /></Specimen>
        <Specimen wide caption="Read-only"><RadioCards legend="Workspace plan" options={plans} defaultValue="organisation" readOnly /></Specimen>
        <Specimen wide caption="Invalid"><RadioCards legend="Workspace plan" options={plans} error="Choose a plan to continue." /></Specimen>
        {sizes.map(size => <Specimen key={size} wide caption={`Size: ${size}`}><RadioCards legend="Workspace plan" options={plans} defaultValue="team" size={size} /></Specimen>)}
        <Specimen wide caption="Icon and long title"><RadioCards legend="Storage" options={[{ value: "shared", title: "Shared storage for every team and external collaborator in your organisation", description: "Files stay with the workspace when someone leaves.", icon: <svg width={16} height={16} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75} aria-hidden="true"><path d="M3 7h7l2 2h9v11H3ZM3 7V4h7l2 3" /></svg> }, { value: "private", title: "Private storage", description: "Invite people to each item separately." }]} /></Specimen>
      </Grid>
    </Section>
    <Section title="Switch" lede="An on or off preference, such as reminders or a weekly digest. It is a checkbox underneath, so it posts with the form like one."><ChoiceStates kind="switch" /></Section>
    <Section title="Fieldset" lede="Fieldset keeps related fields together under a 14px legend, without adding a card around them.">
      <Grid><Specimen caption="Related fields"><Fieldset legend="Contact details" hint="Used for account updates."><Field label="Name"><Input autoComplete="name" /></Field><Field label="Email"><Input type="email" autoComplete="email" /></Field></Fieldset></Specimen><Specimen wide caption="Reset restores what the form owns; the page keeps the document name and plan"><FormBehaviour /></Specimen><Specimen caption="Disabled fieldset"><Fieldset legend="Contact details" disabled><Field label="Name"><Input defaultValue="Dana Whitfield" /></Field><Checkbox label="Send account updates" defaultChecked /><RadioCards legend="Managed plan" defaultValue="team" options={plans} /></Fieldset></Specimen></Grid>
    </Section>
    <Section title="FormGrid" lede="Related fields share label, hint, control and error tracks. The container stacks them on a phone without blank spacer text.">
      <Specimen wide caption="Aligned controls with unequal guidance"><FormGrid><Field label="Company name"><Input defaultValue="Northwind studio" /></Field><Field label="Email domain" hint="Leave blank when people should join by invitation only."><Input defaultValue="northwind.example" /></Field></FormGrid></Specimen>
    </Section>
    <Section title="FormSection" lede="FormSection puts its title and description beside its fields from 900px, and stacks them below that width. With stacked, the title stays above the fields at every width: for a form in a page's column or beside a preview.">
      <Specimen wide caption="A section, with no enclosing card"><FormSection title="Your workspace" description="A recognisable name helps people find the right place."><Field label="Workspace name"><Input defaultValue="Northwind studio" /></Field></FormSection></Specimen>
      <Specimen wide caption="Stacked: the title above the fields at every width"><FormSection stacked title="Your workspace" description="A recognisable name helps people find the right place."><Field label="Workspace name"><Input defaultValue="Northwind studio" /></Field></FormSection></Specimen>
    </Section>
    <Section title="FormActions" lede="The row of buttons that ends a form, with the primary action last. On a long form it can stay pinned to the bottom of the screen."><Specimen wide caption="Secondary, then primary"><FormActions><Button type="button">Cancel</Button><Button type="button" variant="primary">Save changes</Button></FormActions></Specimen></Section>
    <Section title="Kbd" lede="A key or a shortcut drawn as keycaps, for hints and help. The modifier reads Command on a Mac and Control everywhere else."><Grid><Specimen caption="Platform modifier"><Kbd keys={["mod", "K"]} /></Specimen><Specimen caption="A sequence"><Kbd keys={["shift", "enter"]} /></Specimen><Specimen caption="A single key"><Kbd keys={["/"]} /></Specimen></Grid></Section>
    <Section title="Link" lede="Text that takes you somewhere, in the accent ink: inside a sentence, or standing alone as the next step. A link that opens a new tab says so."><Grid>
      {["rest", "hover", "focus", "pressed"].map(state => <Specimen key={state} caption={state}><Force state={state === "rest" ? undefined : state}><Link href="#/forms">Workspace settings</Link></Force></Specimen>)}
      <Specimen caption="External"><Link href="https://codefox.ai" external>Codefox</Link></Specimen><Specimen caption="Standalone"><Link href="#/forms" standalone>View all settings</Link></Specimen><Specimen caption="Router element"><Link asChild standalone><a href="#/kit">View the rest of the kit</a></Link></Specimen><Specimen caption="An icon with the words, inside a sentence">Two thirds of the pipeline sits in Proposal. <Link href="#/forms">Show those deals<Icon name="arrow-right" /></Link></Specimen><Specimen caption="Wrapping"><Link href="#/forms">Read the complete guide to workspace settings, account preferences and team notifications</Link></Specimen>
    </Grid></Section>
    <Section title="Spinner" lede="Shows that something short is loading, and says what. Use it inside a button or beside a field; longer work shows progress instead."><Grid>{sizes.map(size => <Specimen key={size} caption={`Size: ${size}`}><Spinner size={size} label="Loading workspace settings" /></Specimen>)}</Grid></Section>
    <Section title="VisuallyHidden" lede="Words that screen readers announce and nobody sees, such as the name of a button that shows only an icon."><Specimen caption="A named icon action"><Button type="button"><span aria-hidden="true">+</span><VisuallyHidden>Add a workspace</VisuallyHidden></Button></Specimen></Section>
    <Section title="ActionForm and SubmitButton" lede="A form bound to a server action: it blocks a second submit while the first is pending, focuses a refusal and announces a notice. The action returns ActionState from @codefox/shared/http/action and catches with actionError. SubmitButton says it is pending without useFormStatus.">
      <Specimen caption="Rename, refused when the name is empty"><Preview of="ActionForm/ActionForm" /></Specimen>
    </Section>
    <Section title="SearchSelect" lede="A native select under the field look, with a searchable list on a fine pointer when search is set. A form field with known choices stays a select; a list's filter is a FilterMenu.">
      <Specimen caption="Searchable"><Preview of="SearchSelect/SearchSelect" /></Specimen>
    </Section>
    <Section title="Layouts from Form" lede="Form re-exports Fieldset, FormSection and FormActions from FormLayout, so a client form takes them in one import with Field. Import them from FormLayout where no client boundary is needed.">
      <div className="sr-grid">
        <Specimen caption="Fieldset from Form"><Preview of="Form/Fieldset" /></Specimen>
        <Specimen caption="FormSection from Form"><Preview of="Form/FormSection" /></Specimen>
        <Specimen caption="FormActions from Form"><Preview of="Form/FormActions" /></Specimen>
      </div>
    </Section>
  </Page>;
}
