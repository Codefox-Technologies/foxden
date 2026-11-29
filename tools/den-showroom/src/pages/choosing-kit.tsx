import { useRef, useState, type ReactNode } from 'react';
import { Combobox, type ComboboxOption, type LoadOptions } from '@brand/react/Combobox';
import { TagInput, MultiSelect } from '@brand/react/TagInput';
import { MentionsTextarea } from '@brand/react/Mentions';
import { ToggleButton, ToggleGroup } from '@brand/react/Toggle';
import { Slider, RangeSlider } from '@brand/react/Slider';
import { ContextMenu } from '@brand/react/ContextMenu';
import { ColourPicker } from '@brand/react/ColourPicker';
import { Segmented } from '@brand/react/Filter';
import { MenuCheckboxItem, MenuItem, MenuSeparator } from '@brand/react/Popover';
import { Person } from '@brand/react/Avatar';
import { Button, buttonClass } from '@brand/react/controls';
import { Dialog, DialogClose, DialogContent, DialogFooter, DialogTitle, DialogTrigger } from '@brand/react/Dialog';
import { Icon } from '@brand/react/icons';
import { Field } from '@brand/react/Form';
import { Force, InUse, Page, Section, Specimen } from '../kit';
import { Preview } from '../examples';

const people = [
  { id: 'pr', name: 'Priya Raman', email: 'p.raman@lumenworks.example', hue: 'bronze' as const },
  { id: 'tk', name: 'Tobias Kerr', email: 't.kerr@northwind.example', hue: 'azure' as const },
  { id: 'me', name: 'Marcus Ellery', email: 'm.ellery@northwind.example', hue: 'green' as const },
];
const options: ComboboxOption[] = people.map(person => ({ value: person.id, label: person.name, detail: person.email }));
const deals: ComboboxOption[] = [
  { value: 'verde', label: 'Verde Mobility', detail: 'Production sprint, opportunity' },
  { value: 'pearl', label: 'Pearl Textiles', detail: 'Prototype audit, opportunity' },
  { value: 'oasis', label: 'Oasis Dental Group', detail: 'Production sprint, opportunity' },
];
const swatches = [{ value: '#3A6EA5', label: 'Northwind identity' }, { value: '#75486A', label: 'Lumenworks identity' }, { value: '#2F734B', label: 'Field studio identity' }, { value: '#E9D5A1', label: 'Paper stock' }, { value: '#FFFFFF', label: 'Unprinted paper' }];
const sizes = ['touch', 'default', 'sm', 'xs'] as const;
const modes = [{ value: 'required', label: 'Required' }, { value: 'remind', label: 'Send reminders' }, { value: 'locked', label: 'Locked by owner', disabled: true }];
const loadDeals: LoadOptions = async (query, signal) => {
  await new Promise<void>(resolve => setTimeout(resolve, 650));
  if (signal.aborted) return [];
  return deals.filter(deal => deal.label.toLowerCase().includes(query.toLowerCase()));
};
function Grid({ children }: { children: ReactNode }) { return <div className="sr-grid">{children}</div>; }
function Narrow({ children }: { children: ReactNode }) { return <div style={{ width: '100%', maxWidth: 240 }}>{children}</div>; }
/** The company directory fails on the first search; Retry, a real keyboard target in the list, loads it. */
function AsyncFailure() {
  const failures = useRef(1);
  const load: LoadOptions = async () => { if (failures.current > 0) { failures.current -= 1; throw new Error('Directory unavailable'); } return options; };
  return <Combobox label="Signer from the company directory" loadOptions={load} placeholder="Search the directory" />;
}
function DocumentSetup() {
  const [result, setResult] = useState('');
  return <form className="sr-stack" onSubmit={event => { event.preventDefault(); const data = new FormData(event.currentTarget); setResult(`Ready to send to ${data.getAll('signers').length} signers. Selected fields: ${data.getAll('field-flags').join(', ') || 'optional'}.`); }}>
    <h3 className="fx-card-title">Q4 Renewal Order Form, Lumenworks</h3>
    <p className="fx-hint">Prepare the recipients and field settings for this draft.</p>
    <div className="sr-grid">
      <MultiSelect label="Signers" name="signers" options={options} defaultValue={['pr', 'tk']} max={4} renderOption={option => { const person = people.find(p => p.id === option.value)!; return <Person name={person.name} detail={person.email} hue={person.hue} size="xs" />; }} />
      <Combobox label="Related opportunity" name="deal" loadOptions={loadDeals} placeholder="Find a deal" />
      <div className="sr-stack"><span className="fx-choosing-label">Selected field</span><ToggleGroup label="Field settings" type="multiple" items={modes} name="field-flags" defaultValue={['required']} /></div>
      <Slider label="Reminder after" name="reminder" min={1} max={14} defaultValue={3} marks={[1, 7, 14]} format={value => `${value} ${value === 1 ? "day" : "days"}`} />
    </div>
    <MentionsTextarea label="Internal handover" name="handover" people={people} defaultValue="Please check the renewal dates with @" rows={3} />
    <div className="sr-row"><Button type="reset">Reset draft</Button><Button type="submit" variant="primary">Review sending details</Button></div>
    <output className="fx-hint" role="status">{result}</output>
  </form>;
}
/** A combobox inside a dialog, where one Escape must close the list and the next the dialog. */
function CopyRecipientDialog() {
  const [recipient, setRecipient] = useState('');
  return <Dialog>
    <DialogTrigger className={buttonClass()}>Add a copy recipient</DialogTrigger>
    <DialogContent size="sm">
      <DialogTitle>Add a copy recipient</DialogTitle>
      <div style={{ marginTop: 16 }}><Combobox label="Recipient" value={recipient} onValueChange={setRecipient} options={options} placeholder="Name or email" /></div>
      <DialogFooter><DialogClose className={buttonClass()}>Cancel</DialogClose><DialogClose className={buttonClass({ variant: 'primary' })} disabled={!recipient}>Add recipient</DialogClose></DialogFooter>
    </DialogContent>
  </Dialog>;
}

export function ChoosingPage() {
  const [selected, setSelected] = useState('pr');
  const [tags, setTags] = useState<readonly string[]>(['Renewal', 'Legal review']);
  const [message, setMessage] = useState('');
  return <Page title="Choosing" lede="Find a record, choose people, adjust a value or apply a command. Every control uses the worn product’s accent.">
    <InUse>
      <Section title="Prepare a document for signature" lede="Corsac's signing handover: recipients, the related deal, field commands, reminder timing and a note for a colleague, in one form you can submit or reset."><Specimen caption="Lumenworks renewal draft" wide><DocumentSetup /></Specimen></Section>
    </InUse>
    <Section title="Combobox" lede="Finds one record by typing, such as a signer or a related deal, from a list that can load as you type. The field keeps focus while you choose. Nothing is chosen until you move through the list or type, so a bare Enter submits the form; Escape closes the list, then belongs to whatever holds the field.">
      <Grid>
        <Specimen caption="In a dialog: Escape closes the list, then the dialog"><CopyRecipientDialog /></Specimen>
        <Specimen caption="Controlled, selected, clearable"><Combobox label="Document owner" value={selected} onValueChange={setSelected} options={options} name="owner" /></Specimen>
        <Specimen caption="Details, disabled option and custom entry"><Combobox label="Copy recipient" options={[...options, { value: 'archived', label: 'Former legal contact', detail: 'No longer in this workspace', disabled: true }]} allowCustom placeholder="Name or email" /></Specimen>
        <Specimen caption="Async, loading and empty"><Combobox label="Find an opportunity" loadOptions={loadDeals} placeholder="Try Verde or an unknown name" /></Specimen>
        <Specimen caption="The first search fails; Retry loads the directory"><AsyncFailure /></Specimen>
        <Specimen caption="No available choices"><Combobox label="Available reviewers" options={[]} emptyText="No reviewers have joined this workspace." /></Specimen>
        <Specimen caption="Disabled"><Combobox label="Managed account" defaultValue="tk" options={options} disabled /></Specimen>
        <Specimen caption="Read-only"><Combobox label="Signing authority" defaultValue="me" options={options} readOnly /></Specimen>
        <Specimen caption="In a Field, invalid: its label, hint and error"><Field label="Required recipient" hint="They receive the draft before it is sent." error="Choose who should receive the draft." required><Combobox options={options} /></Field></Specimen>
        {['hover', 'focus', 'pressed'].map(state => <Specimen key={state} caption={state}><Force state={state} target={state === 'pressed' ? '.fx-choosing-clear' : '.fx-input-control'}><Combobox label={`Review owner (${state})`} defaultValue="pr" options={options} /></Force></Specimen>)}
        {sizes.map(size => <Specimen key={size} caption={`Size: ${size}`}><Combobox label={`Signer lookup (${size})`} options={options} size={size} placeholder="Choose a signer" /></Specimen>)}
        <Specimen caption="Long text, narrow"><Narrow><Combobox label="Account contact for the Northwind international distribution agreement" options={[{ value: 'long', label: 'Alexandra Montgomery, international partnerships and procurement' }]} defaultValue="long" /></Narrow></Specimen>
      </Grid>
    </Section>
    <Section title="TagInput and MultiSelect" lede="Several values in one field: free tags with TagInput, or known choices with MultiSelect. Enter or a comma adds a value, and Backspace in an empty field removes the last.">
      <Grid>
        <Specimen caption="Free entry, controlled"><TagInput label="Deal categories" value={tags} onValueChange={setTags} options={[{ value: 'Renewal', label: 'Renewal' }, { value: 'Procurement', label: 'Procurement' }]} name="tags" /></Specimen>
        <Specimen caption="Known choices only"><MultiSelect label="Meeting attendees" options={options} defaultValue={['tk']} name="attendees" /></Specimen>
        <Specimen caption="Async suggestions"><MultiSelect label="Linked deals" loadOptions={loadDeals} /></Specimen>
        <Specimen caption="Maximum reached"><MultiSelect label="Approvers" options={options} defaultValue={['pr', 'me']} max={2} /></Specimen>
        <Specimen caption="Empty"><TagInput label="New document tags" placeholder="Type a tag" /></Specimen>
        <Specimen caption="Disabled"><TagInput label="Imported labels" defaultValue={['Contract', 'FY27']} disabled /></Specimen>
        <Specimen caption="Read-only"><TagInput label="Filed under" defaultValue={['Board papers', 'Approved']} readOnly /></Specimen>
        <Specimen caption="In a Field, invalid"><Field label="Required attendees" error="Add at least one attendee." required><MultiSelect options={options} /></Field></Specimen>
        {['hover', 'focus', 'pressed'].map(state => <Specimen key={state} caption={`Token: ${state}`}><Force state={state} target=".fx-tag-remove"><TagInput label={`Remove a label (${state})`} defaultValue={['Signed copy']} /></Force></Specimen>)}
        {sizes.map(size => <Specimen key={size} caption={`Size: ${size}`}><TagInput label={`Workstream labels (${size})`} defaultValue={['Audit']} size={size} /></Specimen>)}
        <Specimen caption="Many and long tokens, narrow"><Narrow><TagInput label="Document collections" defaultValue={['International partnership renewals', 'Security', 'Legal', 'Sales', 'Finance', 'Board review']} /></Narrow></Specimen>
      </Grid>
    </Section>
    <Section title="MentionsTextarea" lede="A text field where typing @ suggests people to mention. A mention is text in the message; it notifies nobody on its own.">
      <Grid>
        <Specimen caption="People with stable hues"><MentionsTextarea label="Internal note" people={people} placeholder="Ask @Priya to check the delivery date" rows={3} /></Specimen>
        <Specimen caption="Empty directory"><MentionsTextarea label="Private draft" people={[]} placeholder="Type @ to see the empty state" rows={3} /></Specimen>
        <Specimen caption="Controlled"><MentionsTextarea label="Reply to Marcus" people={people} value={message} onValueChange={setMessage} rows={3} /></Specimen>
        <Specimen caption="Disabled"><MentionsTextarea label="Closed conversation" people={people} defaultValue="@Tobias Kerr has resolved this request." disabled /></Specimen>
        <Specimen caption="Read-only"><MentionsTextarea label="Published note" people={people} defaultValue="@Priya Raman checked the order form." readOnly /></Specimen>
        <Specimen caption="Invalid"><MentionsTextarea label="Reason for handover" people={people} aria-invalid required /></Specimen>
        {['hover', 'focus'].map(state => <Specimen key={state} caption={state}><Force state={state} target="textarea"><MentionsTextarea label={`Draft comment (${state})`} people={people} /></Force></Specimen>)}
        {sizes.map(size => <Specimen key={size} caption={`Size: ${size}`}><MentionsTextarea label={`Handover comment (${size})`} people={people} size={size} /></Specimen>)}
        <Specimen caption="Narrow, long note"><Narrow><MentionsTextarea label="Delivery handover" people={people} autoGrow defaultValue="The courier has confirmed the parcel is at the Daventry hub. Ask @Priya before changing the delivery address." /></Narrow></Specimen>
      </Grid>
    </Section>
    <Section title="ToggleButton" lede="A command that stays pressed, such as muting a call or pinning a note. It changes a state; to change a view, reach for Tabs or Segmented.">
      <Grid>
        <Specimen caption="Labelled command"><ToggleButton label="Required" defaultPressed icon={<Icon name="check" />} /></Specimen>
        <Specimen caption="Icon only"><ToggleButton aria-label="Pin this document" icon={<Icon name="file" />} /></Specimen>
        <Specimen caption="Key hint"><ToggleButton label="Mute microphone" keys={['m']} /></Specimen>
        {['hover', 'focus', 'pressed'].map(state => <Specimen key={state} caption={state}><Force state={state}><ToggleButton label={`Follow updates (${state})`} defaultPressed={state === 'focus'} /></Force></Specimen>)}
        <Specimen caption="Disabled, pressed"><ToggleButton label="Recording unavailable" pressed disabled /></Specimen>
        <Specimen caption="Read-only"><ToggleButton label="Required by policy" defaultPressed readOnly /></Specimen>
        {sizes.map(size => <Specimen key={size} caption={`Size: ${size}`}><ToggleButton label="Keep transcript" size={size} /></Specimen>)}
        <Specimen caption="Narrow"><Narrow><ToggleButton label="Send reminders to every recipient of the international renewal agreement" /></Narrow></Specimen>
      </Grid>
    </Section>
    <Section title="ToggleGroup" lede="A row of related toggles, such as text alignment, where one or several can be pressed. The arrow keys move between them.">
      <Grid>
        <Specimen caption="Single"><ToggleGroup type="single" label="Call handling" defaultValue="hold" items={[{ value: 'hold', label: 'Hold' }, { value: 'record', label: 'Record' }]} /></Specimen>
        <Specimen caption="Multiple, with a disabled item"><ToggleGroup type="multiple" label="Document flags" items={modes} defaultValue={['required', 'remind']} /></Specimen>
        <Specimen caption="Read-only"><ToggleGroup type="multiple" label="Organisation policy" items={modes} defaultValue={['required']} readOnly /></Specimen>
        <Specimen caption="Disabled"><ToggleGroup type="single" label="Unavailable call controls" items={modes} disabled /></Specimen>
        {['hover', 'focus', 'pressed'].map(state => <Specimen key={state} caption={state}><Force state={state}><ToggleGroup type="multiple" label={`Review flags (${state})`} items={modes} defaultValue={['required']} /></Force></Specimen>)}
        {sizes.map(size => <Specimen key={size} caption={`Size: ${size}`}><ToggleGroup type="single" label={`Visible notes (${size})`} items={[{ value: 'all', label: 'All notes' }, { value: 'mine', label: 'My notes' }]} size={size} /></Specimen>)}
        <Specimen caption="Narrow, wrapping row"><Narrow><ToggleGroup type="multiple" label="Visible activity" items={[{ value: 'calls', label: 'Completed calls' }, { value: 'notes', label: 'Internal notes' }, { value: 'changes', label: 'Record changes' }]} /></Narrow></Specimen>
      </Grid>
    </Section>
    <Section title="Slider and RangeSlider" lede="Sets a number, or a range between two, by dragging along a scale, such as a reminder window. When the exact value matters more than its place on the scale, use a NumberInput.">
      <Grid>
        <Specimen caption="Marks and units"><Slider label="Reminder delay" min={0} max={30} defaultValue={7} marks={[0, 15, 30]} format={value => `${value} ${value === 1 ? "day" : "days"}`} name="delay" /></Specimen>
        <Specimen caption="Range"><RangeSlider label="Contract value" min={0} max={100} step={5} defaultValue={[20, 65]} marks={[0, 50, 100]} format={value => `£${value}k`} name="contract-range" /></Specimen>
        <Specimen caption="Fractional steps, no printed value"><Slider label="Playback speed" min={.5} max={2} step={.1} defaultValue={1} format={value => `${value}×`} showValue={false} /></Specimen>
        <Specimen caption="Disabled"><Slider label="Archived call volume" defaultValue={35} disabled /></Specimen>
        <Specimen caption="Disabled range"><RangeSlider label="Completed review window" defaultValue={[10, 45]} disabled /></Specimen>
        <Specimen caption="Read-only range"><RangeSlider label="Approved scope" defaultValue={[25, 75]} readOnly /></Specimen>
        <Specimen caption="Invalid"><Slider label="Retention outside policy" defaultValue={90} aria-invalid /></Specimen>
        {['hover', 'focus', 'pressed'].map(state => <Specimen key={state} caption={state}><Force state={state} target="input"><Slider label={`Monitor level (${state})`} defaultValue={60} /></Force></Specimen>)}
        {sizes.map(size => <Specimen key={size} caption={`Size: ${size}`}><Slider label={`Reply threshold (${size})`} size={size} defaultValue={40} /></Specimen>)}
        <Specimen caption="Narrow, long label"><Narrow><RangeSlider label="Expected response window for customer support conversations" min={0} max={24} defaultValue={[2, 8]} marks={[0, 12, 24]} format={value => `${value}h`} /></Narrow></Specimen>
      </Grid>
    </Section>
    <Section title="ContextMenu" lede="Actions for the thing under the pointer, opened by a right-click, Shift and F10, or the Menu key. Keep every action somewhere visible too.">
      <Grid>
        <Specimen caption="Document actions"><ContextMenu trigger={<Button>Q4 Renewal Order Form</Button>} items={[{ id: 'open', label: 'Open document', onSelect: () => setMessage('Open document preview selected.') }, { id: 'copy', label: 'Copy document link', disabled: true }, { id: 'archive', label: 'Archive draft', tone: 'danger', separatorBefore: true }]} /></Specimen>
        <Specimen caption="Existing checkable Menu items"><ContextMenu trigger={<Button>Conversation options</Button>} items={<><MenuCheckboxItem value="follow" defaultChecked>Follow replies</MenuCheckboxItem><MenuSeparator /><MenuItem>View customer</MenuItem></>} /></Specimen>
        <Specimen caption="Disabled"><ContextMenu disabled trigger={<Button disabled>Imported document</Button>} items={[]} /></Specimen>
        <Specimen caption="Narrow, keyboard focus"><Narrow><Force state="focus"><ContextMenu trigger={<Button>Verde Mobility</Button>} items={[{ id: 'details', label: 'View opportunity details' }]} /></Force></Narrow></Specimen>
      </Grid>
    </Section>
    <Section title="ColourPicker" lede="Chooses a colour from swatches or as a hex value, such as a form's brand colour. Only a complete six-digit hex value is accepted.">
      <Grid>
        <Specimen caption="Swatches, hex and native"><ColourPicker label="Document identity" swatches={swatches} defaultValue="#3A6EA5" native name="identity-colour" /></Specimen>
        <Specimen caption="Invalid draft"><ColourPicker label="Imported colour" swatches={swatches} defaultValue="#bad" /></Specimen>
        <Specimen caption="Empty"><ColourPicker label="Custom identity colour" swatches={swatches} placeholder="#3A6EA5" /></Specimen>
        <Specimen caption="Disabled"><ColourPicker label="Locked theme" swatches={swatches} defaultValue="#75486A" disabled /></Specimen>
        <Specimen caption="Read-only"><ColourPicker label="Published brand colour" swatches={swatches} defaultValue="#2F734B" readOnly /></Specimen>
        {['hover', 'focus', 'pressed'].map(state => <Specimen key={state} caption={state}><Force state={state} target="input[type=radio]"><ColourPicker label={`Swatch choice (${state})`} swatches={swatches} defaultValue="#3A6EA5" /></Force></Specimen>)}
        {sizes.map(size => <Specimen key={size} caption={`Size: ${size}`}><ColourPicker label={`Workspace colour (${size})`} swatches={swatches.slice(0, 2)} size={size} /></Specimen>)}
        <Specimen caption="Narrow, wrapped swatches"><Narrow><ColourPicker label="Signature page branding for the international distribution agreement" swatches={swatches} native /></Narrow></Specimen>
      </Grid>
    </Section>
    <Section title="Segmented link mode" lede="Segmented can move between pages as well as values: give every option a link, and the page you are on is marked as current.">
      <Grid>
        <Specimen caption="Links, current page"><Segmented label="Opportunity view" value="board" options={[{ value: 'board', label: 'Board', href: '/choosing-kit?view=board' }, { value: 'table', label: 'Table', href: '/choosing-kit?view=table' }, { value: 'cards', label: 'Cards', href: '/choosing-kit?view=cards' }]} /></Specimen>
        <Specimen caption="Existing buttons"><Segmented label="Signing order" defaultValue="parallel" options={[{ value: 'parallel', label: 'In parallel' }, { value: 'order', label: 'In order' }]} /></Specimen>
        <Specimen caption="Small links, narrow"><Narrow><Segmented label="Saved views" size="sm" value="all" options={[{ value: 'all', label: 'All', href: '/choosing-kit' }, { value: 'mine', label: 'Mine', href: '/choosing-kit?mine=1' }]} /></Narrow></Specimen>
      </Grid>
    </Section>
    <Section title="ChoosingList" lede="The option surface Combobox, TagInput and MentionsTextarea share. It never takes focus from its field, so typing carries on while the list follows; Retry stays a real keyboard target. A new picker is built on it rather than on a second list.">
      <Specimen caption="Focus the field to open it"><Preview of="Combobox/ChoosingList" /></Specimen>
    </Section>
    <Section title="Picker" lede="One value from a popover list, for what a native select cannot draw: a mark, a hint, a disabled row with its reason, an optional fuzzy search, and a trigger that is the value itself. Use SearchSelect where a native select must post with a form.">
      <Specimen caption="Marks, hints and a disabled row"><Preview of="Picker/Picker" /></Specimen>
    </Section>
    <Section title="FilterPicker" lede="The single filter pill FilterMenu grew from: one facet in a searchable popover, with a hidden input for a GET form. A filter bar is one FilterMenu, never a row of pickers.">
      <Specimen caption="One facet"><Preview of="Filter/FilterPicker" /></Specimen>
    </Section>
  </Page>;
}
