import { useState } from 'react';
import { FileDrop, FileList, ImageUpload } from '@brand/react/FileDrop';
import { Attachment } from '@brand/react/Attachment';
import { CodeBlock, CodeText } from '@brand/react/CodeBlock';
import { Waveform } from '@brand/react/AudioPlayer';
import { ListEditor } from '@brand/react/ListEditor';
import { QrCode } from '@brand/react/QrCode';
import { type FileItem } from '@brand/react/file-state';
import { Button } from '@brand/react/controls';
import { Card, CardBody } from '@brand/react/controls';
import { Field } from '@brand/react/Form';
import { Select } from '@brand/react/controls';
import { toast } from '@brand/react/toast-store';
import { Force, InUse, Page, Section, Specimen } from '../kit';
import { markUrl } from '../products';
import type { PageProps } from './index';

const mb = 1024 * 1024;
/** A real code's grid (https://l.example.com/open-day?qr=1, level M): a product encodes, the library draws. */
export const QR_SAMPLE: boolean[][] = (["11111110110010011111101111111","10000010101010110010001000001","10111010010001110010101011101","10111010101010000101001011101","10111010011001000111101011101","10000010011010100001101000001","11111110101010101010101111111","00000000100111100100000000000","10110111010001100110001001011","01111101111100000011111110001","10001111101010101110000100110","01000000101001100010111010001","00001111001100001101000101100","01010101011001010001001000111","00111110110000101111110100111","10110100110011000011000110010","11000110011100001000110111010","01101001101101010100110101110","10111110001010011000010000100","00010101100100000111000010100","01101011100001000110111111100","00000000111001101010100011111","11111110111111001111101011010","10000010111000010001100011010","10111010000000101100111110110","10111010110101110101110111001","10111010101001000000000000101","10000010001111110000101011010","11111110101011011011100010010"] as string[]).map((row) => [...row].map((c) => c === '1'));
const note = 'data:text/plain;charset=utf-8,Support%20line%20handover%0AConfirm%20the%20delivery%20date%20with%20Marcus.';
const files: FileItem[] = [
  { id: 'nda', name: 'Mutual NDA, Lumenworks.pdf', size: 246800, type: 'application/pdf', status: 'done' },
  { id: 'order', name: 'Northwind delivery confirmation, order NW-48177, signed copy.pdf', size: 789400, type: 'application/pdf', status: 'uploading', progress: 64 },
  { id: 'recording', name: 'Support line, 15 October.wav', size: 8 * mb, type: 'audio/wav', status: 'uploading' },
  { id: 'logo', name: 'Lumenworks logo.png', size: 48320, type: 'image/png', status: 'failed', error: 'The connection closed before the upload finished.' },
  { id: 'queue', name: 'Accounts for November.csv', size: 3600, type: 'text/csv', status: 'queued' },
];
const peaks = Array.from({ length: 360 }, (_, i) => (0.08 + Math.abs(Math.sin(i * 0.31) * Math.cos(i * 0.11)) * 0.7) * (i > 145 && i < 205 ? 0.12 : 1));


function NativeFileForm() {
  const [result, setResult] = useState('');
  return <form style={{ display: 'grid', gap: 12 }} onSubmit={event => {
    event.preventDefault();
    const files = new FormData(event.currentTarget).getAll('evidence') as File[];
    setResult(files.map(file => file.name).join(', '));
  }}>
    <FileDrop label="Evidence for the delivery claim" name="evidence" accept=".pdf,.txt" multiple required />
    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}><Button type="reset">Clear evidence</Button><Button type="submit">Read selected files</Button></div>
    <output className="fx-file-meta">{result}</output>
  </form>;
}
function CsvDemo() {
  const [name, setName] = useState('');
  return <div style={{ display: 'grid', gap: 12 }}><FileDrop label="Import accounts" accept=".csv,text/csv" maxSize={5 * mb} name="accounts" onFiles={selected => setName(selected[0].name)} />
    {name && <Field label="Map the company column" hint={`${name} is ready to import. Choose the column that holds each company name.`}><Select name="companyColumn" defaultValue="company"><option value="company">Company name</option><option value="organisation">Organisation</option></Select></Field>}</div>;
}
function ListForm() {
  const [result, setResult] = useState('');
  return <form onSubmit={event => { event.preventDefault(); setResult(new FormData(event.currentTarget).getAll('origins').join(', ') || 'No origins saved.'); }} style={{ display: 'grid', gap: 12 }}>
    <ListEditor label="Sites that can show the form" name="origins" defaultValue={['https://northwind.example', 'https://support.northwind.example']} validate={originProblem} placeholder="https://your-site.example" addLabel="Add a site" />
    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}><Button type="reset">Reset</Button><Button type="submit" variant="primary">Save sites</Button></div>
    <output className="fx-file-meta">{result}</output>
  </form>;
}
function originProblem(value: string, index: number, values: readonly string[]) {
  if (!value.trim()) return 'Enter a site address or remove this row.';
  try { const url = new URL(value); if (url.protocol !== 'https:' || url.origin !== value) return 'Use an HTTPS origin with no path.'; }
  catch { return 'Enter a complete site address, including https://.'; }
  if (values.indexOf(value) !== index) return 'This site is already listed.';
}
function ControlledList() {
  const [values, setValues] = useState(['Delivery date confirmed', 'Send the courier reference']);
  return <ListEditor label="Follow-up checklist" value={values} onValueChange={setValues} placeholder="Next action" addLabel="Add an action" />;
}

export function FilesKitPage({ product, v9 }: PageProps) {
  return <Page title="Files and media" lede="Files from a picker, a paste or a drop; attachments, exact code, recording playback and editable lists.">
    <InUse>
      <Section title="Support line, call handover" lede="Cape's call detail and Corsac's document record together: the recording, its evidence and the handover note for the next person.">
        <Specimen wide caption="Recording evidence and the next action"><div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 300px), 1fr))', gap: 16 }}>
          <Card title="Support line, Northwind Outdoor"><CardBody><div style={{ display: 'grid', gap: 16 }}>
            <Waveform label="Caller, 01:52 of 06:14" peaks={peaks} duration={374} time={112} />
            <p className="fx-file-meta">Priya is asking for the order number. Hold from 02:31 to 03:12.</p>
            <Attachment name="Support line handover.txt" size={86} type="text/plain" href={note} variant="card" />
            <ListEditor label="Before closing the call" defaultValue={['Confirm Friday delivery', 'Send Marcus the courier reference']} addLabel="Add follow-up" />
          </div></CardBody></Card>
          <Card title="Related documents"><CardBody><div style={{ display: 'grid', gap: 16 }}>
            <Attachment name="Mutual NDA, Lumenworks.pdf" size={246800} type="application/pdf" variant="card" />
            <FileDrop label="Add evidence to this call" accept=".pdf,.txt,image/*" maxSize={25 * mb} />
            <CodeBlock label="Courier ticket" code="DPD-99120" />
          </div></CardBody></Card>
        </div></Specimen>
      </Section>
    </InUse>
    <Section title="FileDrop" lede="Takes files from a picker, a paste or a drop, and checks their type and size before they upload. The picker still works without JavaScript.">
      <div className="sr-grid">
        <Specimen caption="CSV feeding a mapping step"><CsvDemo /></Specimen>
        <Specimen caption="Required, native form submission and reset"><NativeFileForm /></Specimen>
        {['hover', 'focus', 'pressed'].map(state => <Specimen key={state} caption={`Choose files, ${state}`}><Force state={state}><FileDrop label={`${state === 'hover' ? 'Contract drafts' : state === 'focus' ? 'Signed copies' : 'Delivery receipts'}`} accept="application/pdf" multiple /></Force></Specimen>)}
        <Specimen caption="Hold a file here to see the drag state"><FileDrop label="Drop the signed agreement" /></Specimen>
        <Specimen caption="Disabled"><FileDrop label="Archived record" disabled /></Specimen>
        <Specimen caption="Read-only"><FileDrop label="Documents managed by the owner" readOnly /></Specimen>
        <Specimen caption="Upload in progress"><FileDrop label="Saving the meeting recording" uploading /></Specimen>
        <Specimen caption="Invalid, with a reason"><FileDrop label="New document" accept=".pdf" maxSize={25 * mb} error="PDF only. Choose the exported document." /></Specimen>
        <Specimen caption="Long label in a narrow frame"><div style={{ width: '100%', maxWidth: 260 }}><FileDrop label="Add the signed agreement and all supporting schedules for the Northwind renewal" multiple /></div></Specimen>
      </div>
    </Section>
    <Section title="QrCode" lede="A QR code drawn from its grid of modules: dark on white whatever the theme, with the quiet zone a scanner needs. The product encodes the address and offers the files to download beside it.">
      <div className="sr-grid">
        <Specimen caption="Beside its downloads, named for what it opens"><QrCode modules={QR_SAMPLE} label="QR code for l.example.com/open-day" /></Specimen>
        <Specimen caption="Small, in a row's dialog"><QrCode modules={QR_SAMPLE} label="QR code for l.example.com/open-day" size={120} /></Specimen>
      </div>
    </Section>
    <Section title="FileList" lede="Files on their way up and after, each with its status: queued, uploading, done or failed. A failed file offers a retry.">
      <div className="sr-grid"><Specimen caption="Empty"><FileList files={[]} /></Specimen><Specimen caption="Actions disabled"><FileList files={[files[3]]} disabled onRemove={() => {}} onRetry={() => {}} /></Specimen><Specimen caption="Long file name, narrow width"><div style={{ width: '100%', maxWidth: 260 }}><FileList files={[files[1], files[3]]} /></div></Specimen></div>
    </Section>
    <Section title="ImageUpload" lede="Chooses one image, such as a workspace logo or a profile photo, and previews it before it is saved. It can be square or round.">
      <div className="sr-grid"><Specimen caption="Empty company logo"><ImageUpload label="Workspace logo" name="logo" maxSize={2 * mb} /></Specimen>
        <Specimen caption="Square preview, replace and remove"><ImageUpload label={`${product.name} mark`} defaultValue={markUrl(product.fox, 'head', v9)} /></Specimen>
        <Specimen caption="Round preview"><ImageUpload label="Team avatar" shape="round" defaultValue={markUrl('cape', 'head', v9)} /></Specimen>
        <Specimen caption="Preview locked during upload"><ImageUpload label="Brand image" uploading defaultValue={markUrl('corsac', 'head', v9)} /></Specimen>
        <Specimen caption="Read-only image"><ImageUpload label="Approved partner mark" readOnly defaultValue={markUrl('fennec', 'head', v9)} /></Specimen>
        <Specimen caption="Unavailable preview"><ImageUpload label="Imported avatar" defaultValue="data:image/png;base64,AA==" /></Specimen>
        <Specimen caption="Narrow image picker"><div style={{ width: '100%', maxWidth: 240 }}><ImageUpload label="Northwind customer support team avatar" shape="round" /></div></Specimen>
        {['hover', 'focus', 'pressed'].map((state, index) => <Specimen key={state} caption={`Replace image, ${state}`}><Force state={state} target=".fx-file-drop button"><ImageUpload label={['Sales workspace mark', 'Service desk avatar', 'Delivery team badge'][index]} defaultValue={markUrl(['pampas', 'arctic', 'culpeo'][index], 'head', v9)} /></Force></Specimen>)}
        <Specimen caption="Image rejected"><ImageUpload label="Profile photo" error="Over 2 MB. Choose a smaller image." maxSize={2 * mb} /></Specimen>
      </div>
    </Section>
    <Section title="Attachment" lede="A file attached to a message or a record, as a chip or a card that downloads it. While the record is being edited, it can be removed.">
      <div className="sr-grid">{(['chip', 'card'] as const).map(variant => <Specimen key={variant} caption={`${variant}, downloadable handover note`}><Attachment variant={variant} name={variant === 'chip' ? 'Courier reference.txt' : 'Support line handover.txt'} type="text/plain" size={86} href={note} linkProps={{ download: 'handover.txt' }} onRemove={() => toast('Attachment remove requested', { tone: 'info' })} /></Specimen>)}
        {['hover', 'focus', 'pressed'].map(state => <Specimen key={state} caption={`Download, ${state}`}><Force state={state}><Attachment name={`Call notes, ${state}.txt`} href={note} size={86} /></Force></Specimen>)}
        <Specimen caption="Read-only attachment"><Attachment name="Delivery manifest.csv" size={4800} type="text/csv" /></Specimen>
        <Specimen caption="Router link"><Attachment name="Delivery evidence" asChild><a href="#/files-kit">Open evidence</a></Attachment></Specimen>
        <Specimen caption="Removal disabled"><Attachment name="Signed terms.pdf" size={123000} disabled onRemove={() => {}} /></Specimen>
        <Specimen caption="Narrow, long title"><div style={{ width: '100%', maxWidth: 240 }}><Attachment variant="card" name="Northwind Outdoor, delivery instructions for the Daventry warehouse.txt" size={86} href={note} /></div></Specimen>
      </div>
    </Section>
    <Section title="CodeBlock" lede="Exact text people copy, such as a command or a JSON payload, with a copy button. Long lines scroll inside the block unless you let them wrap.">
      <div className="sr-grid"><Specimen wide caption="An exact command, horizontally scrollable"><CodeBlock label="Connect your client" language="Shell" code={'claude mcp add --transport http northwind https://sign.northwind.example/api/mcp'} /></Specimen>
        <Specimen caption="Wrapped configuration"><CodeBlock label="Webhook event" language="JSON" wrap code={'{\n  "event": "document.signed",\n  "document": "Mutual NDA, Lumenworks",\n  "signer": "Priya Raman"\n}'} /></Specimen>
        <Specimen caption="Without copy"><CodeBlock label="Import columns" copy={false} code="company,email,owner" /></Specimen>
        {['hover', 'focus', 'pressed'].map(state => <Specimen key={state} caption={`Copy, ${state}`}><Force state={state}><CodeBlock label={`Reference for ${state}`} code={`doc_${state}_lumenworks`} /></Force></Specimen>)}
        <Specimen caption="Long source, narrow wrapping"><div style={{ width: '100%', maxWidth: 240 }}><CodeBlock label="Event endpoint" wrap code="https://forms.northwind.example/api/hooks/form-completed?workspace=outdoor-equipment" /></div></Specimen>
        <Specimen caption="Inline ids"><p>Match the delivery to <code className="fx-code">NW-48177</code> before closing the call.</p></Specimen>
      </div>
    </Section>
    <Section title="CodeText" lede="A sentence that names a command, a key or an id: write it with backticks and the backticked parts are drawn in the mono register, inline with the prose. For text people copy, use CodeBlock.">
      <div className="sr-grid"><Specimen caption="A setup fix"><p><CodeText text="Run `foxden email set` to give the box a sender, then `foxden suite sync`." /></p></Specimen>
        <Specimen caption="A key named in a hint"><p><CodeText text="Set `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` once for the whole suite." /></p></Specimen>
        <Specimen caption="A stray backtick stays text"><p><CodeText text="Rename the field `notes to something shorter." /></p></Specimen>
        <Specimen caption="Long command, narrow column"><div style={{ width: '100%', maxWidth: 240 }}><p><CodeText text="Then run `foxden config set ANTHROPIC_API_KEY` and restart Admin." /></p></div></Specimen>
      </div>
    </Section>
    <Section title="Waveform" lede="The shape of a recording, showing what has played and where the playhead is. When it cannot seek, it is a picture with a name.">
      <div className="sr-grid"><Specimen wide caption="Call lane, played to 01:52"><Waveform label="Caller microphone, example peaks" peaks={peaks} duration={374} time={112} /></Specimen>
        <Specimen caption="Peaks pending"><Waveform label="Caller waveform pending" duration={374} /></Specimen>
        <Specimen caption="Quiet line"><Waveform label="Silent segment" peaks={new Array(120).fill(0)} duration={30} time={9} /></Specimen></div>
    </Section>
    <Section title="ListEditor" lede="Edits a short list of values, one per row, such as follow-up tasks. Each row can say why it is not valid, and the list posts with the form.">
      <div className="sr-grid"><Specimen wide caption="Native form submission, validation and reset"><ListForm /></Specimen><Specimen caption="Controlled checklist"><ControlledList /></Specimen>
        <Specimen caption="Empty"><ListEditor label="Signing reminders" placeholder="Reminder message" /></Specimen>
        <Specimen caption="Invalid and duplicate rows"><ListEditor label="Allowed sites" defaultValue={['northwind', 'https://shop.example', 'https://shop.example']} validate={originProblem} /></Specimen>
        <Specimen caption="Read-only"><ListEditor label="Approved callbacks" defaultValue={['https://sign.example/callback']} readOnly /></Specimen>
        <Specimen caption="Disabled"><ListEditor label="Managed domains" defaultValue={['northwind.example']} disabled /></Specimen>
        {(['touch', 'default', 'sm', 'xs'] as const).map((size, index) => <Specimen key={size} caption={`Size: ${size}`}><ListEditor label={`Escalation steps, ${size}`} size={size} defaultValue={[["Check the courier ticket", "Call the depot", "Confirm the date", "Email the customer"][index]]} /></Specimen>)}
        {['hover', 'focus', 'pressed'].map(state => <Specimen key={state} caption={`Add entry, ${state}`}><Force state={state}><ListEditor label={`Checklist ${state}`} /></Force></Specimen>)}
        <Specimen caption="Narrow, long value"><div style={{ width: '100%', maxWidth: 260 }}><ListEditor label="Follow-up instructions" defaultValue={['Confirm the boots reach Marcus before he leaves on Saturday morning.']} /></div></Specimen>
      </div>
    </Section>
  </Page>;
}
