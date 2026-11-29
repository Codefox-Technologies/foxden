import { useState, type FormEvent, type ReactNode } from "react";
import { Button, Card, Chip, IconButton, buttonClass, type ButtonVariant } from "@brand/react/controls";
import type { ControlSize } from "@brand/react/vocabulary";
import { CardBody, CardFooter, CardHeader } from "@brand/react/Card";
import { ConfirmDialog, Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogTitle, DialogTrigger, Drawer, DrawerHeader, useConfirm } from "@brand/react/Dialog";
import { Popover, PopoverContent, PopoverTrigger, Tooltip } from "@brand/react/Popover";
import { Field } from "@brand/react/Form";
import { Input, Textarea } from "@brand/react/inputs";
import { Checkbox } from "@brand/react/Choice";
import { DatePicker } from "@brand/react/DateField";
import { Person } from "@brand/react/Avatar";
import { Link } from "@brand/react/Link";
import { Table, TBody, THead, Td, Th, Tr } from "@brand/react/Table";
import { Timeline, TimelineEvent } from "@brand/react/Timeline";
import { toast } from "@brand/react/Toaster";
import { Icon, type IconName } from "@brand/react/icons";
import { Usage } from "../documentation";
import { Force, InUse, OpenStage, Page, Section, Specimen, States } from "../kit";
import { Preview } from "../examples";

/** Buttons and the overlays they open, on Corsac's signing flow. Local state is demonstration state only. */
const sizes: ControlSize[] = ["touch", "default", "sm", "xs"];
const variants: Array<[ButtonVariant, string, string]> = [
  ["primary", "Primary", "Send reminder"],
  ["secondary", "Secondary", "Preview PDF"],
  ["ghost", "Ghost", "Archive"],
  ["danger", "Danger", "Void document"],
  ["dashed", "Dashed", "Add a signer"],
];
const states = ["hover", "focus", "pressed"] as const;
const forced = (state: (typeof states)[number]) => (state === "pressed" ? "hover pressed" : state);
const narrow = { width: "100%", maxWidth: 220 } as const;
const VOID = {
  title: "Void Mutual NDA, Lumenworks?",
  message: "Priya Raman's signature from 11:42 will be discarded, and Marcus Ellery's link will stop working. Both will be emailed. This can't be undone.",
  confirmLabel: "Void document",
};
const LINK_USAGE = `import { buttonClass } from "@brand/react/controls";

<a className={buttonClass({ variant: "primary" })} href="/documents/nda/send">Send for signature</a>
<a className={buttonClass({ size: "sm" })} href="/documents/nda.pdf" download>Download PDF</a>`;

function Grid({ children }: { children: ReactNode }) { return <div className="sr-grid">{children}</div>; }

/** Who signs, in order: the body of the signing order popover. */
function SigningOrder() {
  return <ol className="sr-stack" style={{ gap: 10, margin: 0, padding: 0, listStyle: "none" }}>
    <li><Person name="Priya Raman" detail="Lumenworks, signed at 11:42" /></li>
    <li><Person name="Marcus Ellery" detail="Northwind, signs second" /></li>
  </ol>;
}

/** The send form's fields and footer: the real dialog and its drawn open state share them. */
function SendFields({ sending = false }: { sending?: boolean }) {
  return <>
    <DialogTitle>Send Mutual NDA, Lumenworks</DialogTitle>
    <DialogDescription>Priya Raman signs first, then Marcus Ellery. Each gets their own signing link by email.</DialogDescription>
    <div className="sr-stack" style={{ marginTop: 16 }}>
      <Field label="Message to signers" hint="Shown above the document in the invitation email.">
        <Textarea name="message" defaultValue="Please review and sign the mutual NDA before our call on Thursday." />
      </Field>
      <DatePicker label="Sign by" name="deadline" defaultValue="2026-11-06" today="2026-11-02" required />
      <Checkbox name="copy" label="Email me the signed copy" defaultChecked />
    </div>
    <DialogFooter>
      <DialogClose className={buttonClass()} disabled={sending}>Cancel</DialogClose>
      <Button type="submit" variant="primary" loading={sending} loadingLabel="Sending">Send to 2 signers</Button>
    </DialogFooter>
  </>;
}

/** The send dialog: a form inside, its actions in the footer, and no dismissing it while the invitation is on its way. */
function SendDialog({ trigger, onSent }: { trigger: ReactNode; onSent: () => void }) {
  const [open, setOpen] = useState(false);
  const [sending, setSending] = useState(false);
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setSending(true);
    window.setTimeout(() => {
      setSending(false);
      setOpen(false);
      onSent();
      toast("Sent to Priya Raman and Marcus Ellery.", { tone: "success" });
    }, 1200);
  };
  return <Dialog open={open} onOpenChange={setOpen}>
    {trigger}
    <DialogContent dismissible={!sending}>
      <form onSubmit={submit}><SendFields sending={sending} /></form>
    </DialogContent>
  </Dialog>;
}

/** A dialog's open state, drawn: the same parts inside the dialog's own classes. */
function DialogPicture({ size, closeLabel, children }: { size?: "sm" | "lg"; closeLabel?: string; children: ReactNode }) {
  return <OpenStage modal>
    <Dialog>
      <div className={`fx-dialog${size ? ` fx-dialog-${size}` : ""}`}>
        {children}
        {closeLabel && <IconButton className="fx-dialog-x" aria-label={closeLabel}><Icon name="x" /></IconButton>}
      </div>
    </Dialog>
  </OpenStage>;
}

function RenameDialog() {
  const [name, setName] = useState("Mutual NDA, Lumenworks");
  const [open, setOpen] = useState(false);
  return <div className="sr-stack">
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger className={buttonClass()}>Rename</DialogTrigger>
      <DialogContent size="sm">
        <form onSubmit={event => { event.preventDefault(); setName(String(new FormData(event.currentTarget).get("name")).trim() || name); setOpen(false); }}>
          <DialogTitle>Rename document</DialogTitle>
          <div className="sr-stack" style={{ marginTop: 16 }}><Field label="Document name"><Input name="name" defaultValue={name} required /></Field></div>
          <DialogFooter><DialogClose className={buttonClass()}>Cancel</DialogClose><Button type="submit" variant="primary">Save name</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
    <span role="status" className="fx-hint">Current name: {name}</span>
  </div>;
}

const SIGNERS = [
  { name: "Priya Raman", company: "Lumenworks", role: "Signer", status: "Signed at 11:42" },
  { name: "Marcus Ellery", company: "Northwind", role: "Signer", status: "Link opened Friday 16:05" },
  { name: "Dana Whitfield", company: "Northwind", role: "Receives a copy", status: "Gets the sealed PDF" },
];

function SignersTable() {
  return <Table caption="Signing order">
    <THead><Tr><Th>Person</Th><Th>Company</Th><Th>Role</Th><Th>Status</Th></Tr></THead>
    <TBody>{SIGNERS.map(s => <Tr key={s.name}><Td><Person name={s.name} /></Td><Td>{s.company}</Td><Td>{s.role}</Td><Td>{s.status}</Td></Tr>)}</TBody>
  </Table>;
}

function ReviewDialog() {
  return <Dialog>
    <DialogTrigger className={buttonClass()}>Review signing order</DialogTrigger>
    <DialogContent size="lg" closeLabel="Close">
      <DialogTitle>Signing order, Mutual NDA</DialogTitle>
      <DialogDescription>Each person signs in turn. Dana receives the sealed copy once both signatures are in.</DialogDescription>
      <div style={{ marginTop: 16 }}><SignersTable /></div>
      <DialogFooter><DialogClose className={buttonClass({ variant: "primary" })}>Done</DialogClose></DialogFooter>
    </DialogContent>
  </Dialog>;
}

type DocState = "draft" | "sent" | "voided";

function Activity({ state }: { state: DocState }) {
  return <Timeline aria-label="Document activity" order="descending" timeZone="Europe/London">
    {state === "voided" && <TimelineEvent at="2026-11-02T11:50:00Z" title="Voided" by="Dana Whitfield" icon={<Icon name="ban" />}>Both signers were emailed.</TimelineEvent>}
    {state !== "draft" && <TimelineEvent at="2026-11-02T11:44:00Z" title="Sent for signature" by="Dana Whitfield" icon={<Icon name="send" />}>To Priya Raman, then Marcus Ellery.</TimelineEvent>}
    <TimelineEvent at="2026-11-02T11:02:00Z" title="Fields placed" by="Dana Whitfield" icon={<Icon name="pen-line" />}>Two signature fields and two dates.</TimelineEvent>
    <TimelineEvent at="2026-11-01T16:05:00Z" title="Uploaded" by="Dana Whitfield" icon={<Icon name="upload" />}>Mutual NDA, Lumenworks.pdf, 4 pages.</TimelineEvent>
  </Timeline>;
}

/** A drawer's body scrolls between its sticky head and a footer that stays put. */
function ActivityDrawer({ open, onClose, state, side }: { open: boolean; onClose: () => void; state: DocState; side?: "left" | "right" }) {
  return <Drawer open={open} onClose={onClose} side={side}>
    <DrawerHeader title="Activity" subtitle="Mutual NDA, Lumenworks" />
    <div style={{ flex: 1, overflowY: "auto", padding: "16px 20px" }}><Activity state={state} /></div>
    <DialogFooter style={{ margin: 0, padding: "12px 20px 16px" }}><Button onClick={() => toast("Audit trail downloaded.")}><Icon name="download" />Download audit trail</Button></DialogFooter>
  </Drawer>;
}

function DrawerExample({ side = "right" }: { side?: "left" | "right" }) {
  const [open, setOpen] = useState(false);
  return <>
    <Button onClick={() => setOpen(true)}><Icon name={side === "left" ? "panel-left" : "history"} />{side === "left" ? "Open from the left" : "Show activity"}</Button>
    <ActivityDrawer open={open} onClose={() => setOpen(false)} state="sent" side={side} />
  </>;
}

function DocumentExample() {
  const confirm = useConfirm();
  const [state, setState] = useState<DocState>("draft");
  const [activity, setActivity] = useState(false);
  const [notice, setNotice] = useState("Ready to send. Priya Raman signs first.");
  const chip = { draft: <Chip tone="quiet">Draft</Chip>, sent: <Chip tone="info">Out for signature</Chip>, voided: <Chip>Voided</Chip> }[state];
  const remind = async () => {
    if (await confirm({ title: "Send a reminder to Marcus Ellery?", message: "He opened his signing link on Friday at 16:05 and has not signed yet.", confirmLabel: "Send reminder", tone: "primary" })) setNotice("Reminder sent to Marcus Ellery.");
  };
  const voidIt = async () => {
    if (await confirm(VOID)) { setState("voided"); setNotice("Voided. Priya Raman and Marcus Ellery have been emailed."); }
  };
  const actions = <>
    {state === "draft" && <SendDialog onSent={() => { setState("sent"); setNotice("Out for signature. Waiting for Priya Raman."); }} trigger={<DialogTrigger className={buttonClass({ variant: "primary" })}><Icon name="send" />Send for signature</DialogTrigger>} />}
    {state === "draft" && <a className={buttonClass()} href="#/pages-kit?section=pdfpages">Preview PDF</a>}
    {state === "sent" && <Button onClick={remind}>Send a reminder</Button>}
    {state === "sent" && <Button variant="danger" onClick={voidIt}>Void document</Button>}
    {state === "voided" && <Button onClick={() => { setState("draft"); setNotice("A new draft is ready. The voided copy stays in the audit trail."); }}>Duplicate as draft</Button>}
    <Popover><PopoverTrigger className={buttonClass({ variant: "ghost" })}>Signing order</PopoverTrigger><PopoverContent aria-label="Signing order"><SigningOrder /></PopoverContent></Popover>
    <Tooltip content="Activity"><IconButton aria-label="Activity" onClick={() => setActivity(true)}><Icon name="history" /></IconButton></Tooltip>
  </>;
  return <Card>
    <CardHeader title="Mutual NDA, Lumenworks" subtitle="2 signers, edited today at 11:02" aside={chip} ruled />
    <CardBody><SigningOrder /></CardBody>
    <CardFooter actions={actions}><span role="status" className="fx-hint">{notice}</span></CardFooter>
    <ActivityDrawer open={activity} onClose={() => setActivity(false)} state={state} />
  </Card>;
}

function SendOnce() {
  const [sending, setSending] = useState(false);
  return <Button variant="primary" loading={sending} loadingLabel="Sending reminder" onClick={() => { setSending(true); window.setTimeout(() => { setSending(false); toast("Reminder sent to Marcus Ellery.", { tone: "success" }); }, 1600); }}>Send a reminder</Button>;
}

function VoidExample() {
  const confirm = useConfirm();
  const [result, setResult] = useState("");
  return <div className="sr-stack">
    <Button variant="danger" onClick={async () => setResult(await confirm(VOID) ? "Voided. Both signers have been emailed." : "Kept. Nothing was sent.")}>Void document</Button>
    <span role="status" className="fx-hint">{result}</span>
  </div>;
}

function RemindExample() {
  const confirm = useConfirm();
  const [result, setResult] = useState("");
  return <div className="sr-stack">
    <Button onClick={async () => setResult(await confirm({ title: "Send a reminder to Marcus Ellery?", message: "He opened his signing link on Friday at 16:05 and has not signed yet.", confirmLabel: "Send reminder", tone: "primary" }) ? "Reminder sent." : "No reminder sent.")}>Send a reminder</Button>
    <span role="status" className="fx-hint">{result}</span>
  </div>;
}

function RevokeExample() {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  return <div className="sr-stack">
    <Button variant="danger" disabled={done} onClick={() => setOpen(true)}>Revoke Marcus's link</Button>
    <ConfirmDialog open={open} busy={busy} busyLabel="Revoking the link…" title="Revoke Marcus Ellery's signing link?" message="The link stops working at once. You can send him a new one later." confirmLabel="Revoke link"
      onCancel={() => setOpen(false)} onConfirm={() => { setBusy(true); window.setTimeout(() => { setBusy(false); setOpen(false); setDone(true); }, 1500); }} />
    <span role="status" className="fx-hint">{done ? "Link revoked. Marcus can no longer sign." : "Confirming keeps the dialog open until the work is done: Escape does nothing, both buttons say they are unavailable and keep the focus, and a status line says what is happening."}</span>
  </div>;
}

function Toolbar() {
  const tools: Array<[string, IconName, string]> = [
    ["Download PDF", "download", "Mutual NDA, Lumenworks downloaded."],
    ["Copy signing link", "copy", "Signing link copied."],
    ["Share with your team", "share-2", "Shared with Northwind legal."],
    ["Archive", "archive", "Archived. Find it under Archived documents."],
  ];
  return <div className="sr-row" style={{ gap: 4 }} role="toolbar" aria-label="Document tools">
    {tools.map(([label, icon, notice]) => <Tooltip key={label} content={label}><IconButton aria-label={label} onClick={() => toast(notice)}><Icon name={icon} /></IconButton></Tooltip>)}
  </div>;
}

export function ActionsKitPage() {
  return <Page title="Actions and overlays" lede="Buttons, icon buttons and links that look like buttons, with the dialogs, drawers, confirmations, popovers and tooltips they open.">
    <InUse>
      <Section title="A document ready to send" lede="Corsac's document card. Send it through the dialog, check the signing order, open its activity, then remind a signer or void it with a confirmation that names what it discards.">
        <Specimen wide caption="Corsac document"><DocumentExample /></Specimen>
      </Section>
    </InUse>

    <Section title="Button" lede="The native button in five variants. Give a surface one primary action, use secondary for the rest, ghost inside other chrome, danger only for an action that takes something away, and dashed for the place where one more thing can be added. Icons go in the leading and trailing slots; asChild puts the whole button on a link.">
      <Grid>
        <Specimen wide caption="Every variant, every state, forced"><States nameWidth={92} columnMin={124} rows={variants.map(([variant, name, label]) => ({ name, render: props => <Button variant={variant} {...props}>{label}</Button> }))} /></Specimen>
        {sizes.map(size => <Specimen key={size} caption={`Size: ${size}`}><div className="sr-row"><Button size={size} variant="primary">Send</Button><Button size={size}>Preview</Button><Button size={size} variant="ghost">Archive</Button></div></Specimen>)}
        <Specimen caption="One primary on a surface"><div className="sr-row"><Button>Cancel</Button><Button variant="primary">Send to 2 signers</Button></div></Specimen>
        <Specimen caption="Loading, with its own label"><Button variant="primary" loading loadingLabel="Sending">Send for signature</Button></Specimen>
        <Specimen caption="Loading, keeping its label"><Button loading>Export responses</Button></Specimen>
        <Specimen caption="Sends once, try it"><SendOnce /></Specimen>
        <Specimen caption="Icon and label"><div className="sr-row"><Button variant="primary"><Icon name="send" />Send for signature</Button><Button><Icon name="download" />Download PDF</Button><Button variant="ghost">Next document<Icon name="arrow-right" /></Button></div></Specimen>
        <Specimen caption="Leading and trailing slots"><div className="sr-row"><Button variant="primary" leading={<Icon name="send" />}>Send for signature</Button><Button trailing={<Icon name="arrow-right" />}>Next document</Button></div></Specimen>
        <Specimen caption="Loading takes the leading icon's place"><div className="sr-row"><Button leading={<Icon name="download" />}>Download PDF</Button><Button leading={<Icon name="download" />} loading>Download PDF</Button></div></Specimen>
        <Specimen caption="Dashed and block: a place to add one more"><div style={narrow}><Button variant="dashed" block leading={<Icon name="plus" />}>I sign too (Dana Whitfield)</Button></div></Specimen>
        <Specimen caption="Block, at the foot of a narrow panel"><div style={narrow}><Button variant="primary" block>Send to 2 signers</Button></div></Specimen>
        <Specimen caption="asChild: a link wearing the button"><Button asChild variant="primary" trailing={<Icon name="arrow-right" />}><a href="#/pages-kit?section=pdfpages">Open the document</a></Button></Specimen>
        <Specimen caption="Danger, loading"><Button variant="danger" loading loadingLabel="Voiding">Void document</Button></Specimen>
        <Specimen caption="Long label, narrow container"><div style={narrow}><Button variant="primary">Send the revised agreement to every signer</Button></div></Specimen>
        <Specimen caption="A row that wraps, narrow container"><div className="sr-row" style={narrow}><Button>Save draft</Button><Button variant="primary">Send for signature</Button></div></Specimen>
      </Grid>
    </Section>

    <Section title="IconButton" lede="A button that is only an icon, such as the actions in a card head or a toolbar. Its accessible name is required, so give it the words a tooltip would show.">
      <Grid>
        <Specimen wide caption="Every variant, every state, forced"><States nameWidth={120} columnMin={64} rows={[
          { name: "Ghost (default)", render: props => <IconButton aria-label="More actions" {...props}><Icon name="more" /></IconButton> },
          { name: "Secondary", render: props => <IconButton variant="secondary" aria-label="Download PDF" {...props}><Icon name="download" /></IconButton> },
          { name: "Primary", render: props => <IconButton variant="primary" aria-label="Add a signer" {...props}><Icon name="plus" /></IconButton> },
          { name: "Danger", render: props => <IconButton variant="danger" aria-label="Delete draft" {...props}><Icon name="trash-2" /></IconButton> },
        ]} /></Specimen>
        <Specimen caption="Named, with a matching tooltip"><Tooltip content="Copy signing link"><IconButton aria-label="Copy signing link" onClick={() => toast("Signing link copied.")}><Icon name="copy" /></IconButton></Tooltip></Specimen>
        <Specimen caption="Beside small buttons: the same height"><div className="sr-row" style={{ gap: 8 }}><Button size="sm">Preview</Button><Button size="sm" variant="primary">Send</Button><IconButton aria-label="More actions"><Icon name="more" /></IconButton></div></Specimen>
        <Specimen caption="Loading"><IconButton aria-label="Refreshing the document" loading><Icon name="refresh-cw" /></IconButton></Specimen>
        <Specimen caption="A toolbar of icon actions"><Toolbar /></Specimen>
      </Grid>
    </Section>

    <Section title="buttonClass()" lede="The button's look on something that is not a button: a link that navigates, a download, or a disclosure's summary. It takes the same variant and size.">
      <Grid>
        {variants.slice(0, 3).map(([variant, name]) => <Specimen key={variant} caption={`Link: ${name.toLowerCase()}`}><a className={buttonClass({ variant })} href="#/pages-kit?section=pdfpages">{variant === "primary" ? "Open the document" : variant === "secondary" ? "Preview PDF" : "View audit trail"}</a></Specimen>)}
        {sizes.map(size => <Specimen key={size} caption={`Link, size: ${size}`}><a className={buttonClass({ size })} href="#/pages-kit?section=pdfpages">Preview PDF</a></Specimen>)}
        {states.map(state => <Specimen key={state} caption={`Link: ${state}`}><Force state={forced(state)}><a className={buttonClass()} href="#/pages-kit?section=pdfpages">Preview PDF</a></Force></Specimen>)}
        <Specimen caption="With an icon"><a className={buttonClass({ size: "sm" })} href="#/pages-kit?section=pdfpages"><Icon name="file-text" />Open the PDF</a></Specimen>
        <Specimen caption="A disclosure's summary"><details><summary className={buttonClass({ size: "sm" })}>Show signing order</summary><div style={{ marginTop: 12 }}><SigningOrder /></div></details></Specimen>
        <Specimen caption="Long label, narrow container"><div style={narrow}><a className={buttonClass()} href="#/pages-kit?section=pdfpages">Preview the revised agreement as a PDF</a></div></Specimen>
      </Grid>
      <Usage code={LINK_USAGE} label="buttonClass usage" />
    </Section>

    <Section title="Dialog" lede="A modal task that blocks the page until it is done or cancelled, such as sending a document. Put the form inside and its actions in the footer; below 640px it rises from the bottom of the screen.">
      <Grid>
        <Specimen caption="A form inside, footer actions"><SendDialog onSent={() => {}} trigger={<DialogTrigger className={buttonClass({ variant: "primary" })}>Send for signature</DialogTrigger>} /></Specimen>
        <Specimen caption="Size: sm, 400px"><RenameDialog /></Specimen>
        <Specimen caption="Size: lg, 720px, with a close button"><ReviewDialog /></Specimen>
        <Specimen wide caption="Open: the send form, drawn in place"><DialogPicture><form onSubmit={event => event.preventDefault()}><SendFields /></form></DialogPicture></Specimen>
        <Specimen wide caption="Open: sending, so Escape and the backdrop wait"><DialogPicture><form onSubmit={event => event.preventDefault()}><SendFields sending /></form></DialogPicture></Specimen>
        <Specimen wide caption="Open: lg with its close button, drawn in place"><DialogPicture size="lg" closeLabel="Close">
          <DialogTitle>Signing order, Mutual NDA</DialogTitle>
          <DialogDescription>Each person signs in turn. Dana receives the sealed copy once both signatures are in.</DialogDescription>
          <div style={{ marginTop: 16 }}><SignersTable /></div>
          <DialogFooter><Button variant="primary">Done</Button></DialogFooter>
        </DialogPicture></Specimen>
        <Specimen caption="Open: a long title, narrow frame"><div style={{ width: "100%", maxWidth: 320 }}><DialogPicture size="sm" closeLabel="Close">
          <DialogTitle>Rename the data processing addendum for Harbor Freight</DialogTitle>
          <DialogDescription>Signers see the new name in their next reminder.</DialogDescription>
          <DialogFooter><Button>Cancel</Button><Button variant="primary">Save name</Button></DialogFooter>
        </DialogPicture></div></Specimen>
      </Grid>
    </Section>

    <Section title="Drawer" lede="A full-height panel from the edge of the screen, over the list it was opened from, such as a document's activity. Its head stays put while the body scrolls.">
      <Grid>
        <Specimen caption="From the right, with a sticky head"><DrawerExample /></Specimen>
        <Specimen caption="From the left"><DrawerExample side="left" /></Specimen>
        <Specimen wide caption="Open: drawn in place"><OpenStage modal edge="end">
          <Dialog>
            <div className="fx-dialog fx-dialog-drawer">
              <DrawerHeader title="Activity" subtitle="Mutual NDA, Lumenworks" />
              <div style={{ flex: 1, overflow: "hidden", padding: "16px 20px" }}><Activity state="sent" /></div>
              <DialogFooter style={{ margin: 0, padding: "12px 20px 16px" }}><Button><Icon name="download" />Download audit trail</Button></DialogFooter>
            </div>
          </Dialog>
        </OpenStage></Specimen>
      </Grid>
    </Section>

    <Section title="ConfirmDialog and useConfirm" lede="The step before something that cannot be undone. Mount ConfirmProvider once, then await useConfirm() anywhere below it, never window.confirm. A destructive confirmation names what it discards, and Cancel holds the focus.">
      <Grid>
        <Specimen caption="Destructive, try it"><VoidExample /></Specimen>
        <Specimen caption="Primary: confirms its own button"><RemindExample /></Specimen>
        <Specimen caption="Controlled, busy while the work runs"><RevokeExample /></Specimen>
        <Specimen wide caption="Open: destructive, Cancel focused"><DialogPicture size="sm">
          <DialogTitle>{VOID.title}</DialogTitle>
          <DialogDescription className="fx-dialog-message">{VOID.message}</DialogDescription>
          <DialogFooter><Force state="focus" target="[data-autofocus]"><Button data-autofocus="">Cancel</Button></Force><Button variant="danger">{VOID.confirmLabel}</Button></DialogFooter>
        </DialogPicture></Specimen>
        <Specimen wide caption="Open: primary, its own button focused"><DialogPicture size="sm">
          <DialogTitle>Send a reminder to Marcus Ellery?</DialogTitle>
          <DialogDescription className="fx-dialog-message">He opened his signing link on Friday at 16:05 and has not signed yet.</DialogDescription>
          <DialogFooter><Button>Cancel</Button><Force state="focus" target="[data-autofocus]"><Button variant="primary" data-autofocus="">Send reminder</Button></Force></DialogFooter>
        </DialogPicture></Specimen>
      </Grid>
    </Section>

    <Section title="Popover" lede="A small panel anchored to its trigger, for detail you check and close, such as who signs next. It closes on Escape or a press outside, and focus returns to the trigger.">
      <Grid>
        <Specimen caption="Below, aligned to the start"><Popover><PopoverTrigger className={buttonClass()}>Signing order</PopoverTrigger><PopoverContent aria-label="Signing order"><SigningOrder /></PopoverContent></Popover></Specimen>
        <Specimen caption="Above, aligned to the end"><div className="sr-row" style={{ justifyContent: "flex-end", width: "100%" }}><Popover><PopoverTrigger className={buttonClass({ variant: "ghost" })}>Why is Marcus waiting?</PopoverTrigger><PopoverContent side="top" align="end" aria-label="Why Marcus is waiting"><p style={{ margin: 0 }}>Marcus signs second. His link opens once Priya has signed, and she signed at 11:42.</p></PopoverContent></Popover></div></Specimen>
        {states.map(state => <Specimen key={state} caption={`Trigger: ${state}`}><Popover><Force state={forced(state)}><PopoverTrigger className={buttonClass()}>Signing order</PopoverTrigger></Force><PopoverContent aria-label="Signing order"><SigningOrder /></PopoverContent></Popover></Specimen>)}
        <Specimen caption="Open: drawn in place"><OpenStage>
          <Button aria-haspopup="dialog" aria-expanded="true">Signing order</Button>
          <div className="fx-popover" role="dialog" aria-label="Signing order" data-side="bottom" data-align="start"><SigningOrder /></div>
        </OpenStage></Specimen>
        <Specimen wide caption="Open: long text wraps at its width"><OpenStage align="end">
          <Button variant="ghost" aria-haspopup="dialog" aria-expanded="true">Why is Marcus waiting?</Button>
          <div className="fx-popover" role="dialog" aria-label="Why Marcus is waiting" data-side="bottom" data-align="end"><p style={{ margin: 0 }}>Marcus signs second. His link opens once Priya has signed, and he last opened it on Friday at 16:05. Corsac sends him a reminder every three days until he signs or the document is voided. <Link href="#/actions-kit">Change the reminders</Link></p></div>
        </OpenStage></Specimen>
      </Grid>
    </Section>

    <Section title="Tooltip" lede="A short hint on hover or keyboard focus, such as an icon button's name. It adds to a name and never replaces one, and along a toolbar the next hint arrives at once.">
      <Grid>
        <Specimen caption="On an icon button"><Tooltip content="Copy signing link"><IconButton aria-label="Copy signing link" onClick={() => toast("Signing link copied.")}><Icon name="copy" /></IconButton></Tooltip></Specimen>
        <Specimen caption="A hint beside a full name"><Tooltip content="Priya signs first, then Marcus"><Button variant="primary">Send for signature</Button></Tooltip></Specimen>
        <Specimen caption="Below its trigger"><Tooltip content="Download a signed copy" side="bottom"><IconButton variant="secondary" aria-label="Download a signed copy"><Icon name="download" /></IconButton></Tooltip></Specimen>
        <Specimen caption="A toolbar: the next hint arrives at once"><Toolbar /></Specimen>
        <Specimen caption="Open: drawn in place"><OpenStage align="center">
          <div className="fx-tooltip" role="tooltip" data-side="top">Copy signing link</div>
          <Force state="hover" target="button"><IconButton aria-label="Copy signing link"><Icon name="copy" /></IconButton></Force>
        </OpenStage></Specimen>
        <Specimen caption="Open: a long hint wraps"><OpenStage align="center">
          <div className="fx-tooltip" role="tooltip" data-side="top">Share with your team. Everyone in Northwind legal can view the document and its audit trail.</div>
          <Force state="focus" target="button"><IconButton aria-label="Share with your team"><Icon name="share-2" /></IconButton></Force>
        </OpenStage></Specimen>
      </Grid>
    </Section>
    <Section title="BugReportButton and BugReportDialog" lede="The bug-report row at the foot of every product's rail, and the dialog it opens. The dialog posts to the product's own relay, never to Pulse; the relay stamps who sent it and from where out of its session.">
      <div className="sr-grid">
        <Specimen caption="The rail's row"><Preview of="BugReportDialog/BugReportButton" /></Specimen>
        <Specimen caption="The dialog from another trigger"><Preview of="BugReportDialog/BugReportDialog" /></Specimen>
      </div>
    </Section>
  </Page>;
}
