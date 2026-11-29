import { useState } from "react";
import { Avatar, AvatarStack, type AvatarStatus } from "@brand/react/Avatar";
import { OptionList, PaletteItem, SignerTile } from "@brand/react/Builder";
import { CardBody, CardFooter, CardHeader, CardSep, SubHead } from "@brand/react/Card";
import { Button, Card, Chip, IconButton, type ChipTone } from "@brand/react/controls";
import { Figure, FiguresBand } from "@brand/react/Figures";
import { FilterMenu, Segmented, pressFacet, type FilterFacet } from "@brand/react/Filter";
import { HeadBand, ScopeLine, SyncState, Facts } from "@brand/react/Frame";
import { PageHeader } from "@brand/react/feedback";
import { DetailLayout, Workspace } from "@brand/react/Layouts";
import { Link } from "@brand/react/Link";
import { List, ListItem } from "@brand/react/List";
import { MachineLine } from "@brand/react/MachineLine";
import { PdfThumbnails, type PdfDocument, type PdfPageLoader } from "@brand/react/PdfPages";
import { LogoTile } from "@brand/react/Marks";
import { Alert } from "@brand/react/Notice";
import { RowActions, type RowAction } from "@brand/react/RowActions";
import { BulkBar, BulkSelectionProvider, PickAll, PickBox, useBulkSelect } from "@brand/react/Selection";
import { Table, THead, TBody, Tr, Th, Td, IdentCell, TableEmpty } from "@brand/react/Table";
import { Timeline, TimelineEvent } from "@brand/react/Timeline";
import { ToolbarBand } from "@brand/react/ToolbarBand";
import { SearchInput } from "@brand/react/inputs";
import { Icon, type IconName } from "@brand/react/icons";
import { hueFor, personHueMap } from "@brand/react/person-hues";
import { toast } from "@brand/react/toast-store";
import data from "./corsac-data.json";
import { labUrl } from "../products";
import { LibraryGaps } from "./gaps";

const people: Record<string, string> = {
  "Priya Raman": "p.raman@lumenworks.example",
  "Marcus Ellery": "m.ellery@northwind.example",
  "Tobias Kerr": "t.kerr@northwind.example",
  "Hannah Okafor": "hannah.okafor@fastmail.example",
  "Grace Lindqvist": "g.lindqvist@northwind.example",
  "Samuel Achterberg": "s.achterberg@harborlytics.example",
  "Ines Moreau": "i.moreau@harborlytics.example",
  "Dana Whitfield": "dana@northwind.example",
};
const preview = (label: string) => { toast(label, { description: "Preview only" }); };
const first = (name: string) => name.split(" ")[0];
const status: Record<string, { label: string; tone: ChipTone; icon: IconName }> = {
  draft: { label: "Draft", tone: "quiet", icon: "circle-dashed" },
  pending: { label: "Out for signature", tone: "info", icon: "send" },
  completed: { label: "Completed", tone: "success", icon: "circle-check" },
  declined: { label: "Declined", tone: "danger", icon: "circle-x" },
};
/** The lab's file glyphs, all in the icon set. */
const fileIcon = (name: string): IconName => name as IconName;
const figureData = [
  { name: "Out for signature", value: 2, unit: "documents", status: "pending", detail: "1 of 4 signatures in, waiting on Marcus and Samuel" },
  { name: "Completed", value: 2, status: "completed", detail: "Sealed, certificate attached" },
  { name: "Drafts", value: 1, status: "draft", detail: "Q4 Renewal is ready to send" },
  { name: "Declined", value: 1, status: "declined", detail: "Reseller Addendum, Q4 2026, by Priya" },
];
const documentHref = (title: string) => title === "Q4 Renewal Order Form, Lumenworks"
  ? "#/acceptance/corsac-builder" : title === "Mutual NDA, Lumenworks" ? labUrl("corsac-document-pending") : undefined;
type DocumentRow = typeof data.documents[number];
function documentActions(doc: DocumentRow): RowAction[] {
  const href = documentHref(doc.t);
  const actions: RowAction[] = [href ? { label: "Open", href, icon: <Icon name="arrow-up-right" /> } : { label: "Open", run: () => preview(doc.t), icon: <Icon name="arrow-up-right" /> }];
  if (doc.st === "declined") actions.push(
    { label: `Reply to ${first(doc.signers[0][0])}`, run: () => preview(`Reply to ${first(doc.signers[0][0])}`), icon: <Icon name="mail" /> },
    { label: "Send a new version", run: () => preview("Send a new version"), icon: <Icon name="upload" /> },
  );
  if (doc.st !== "pending") actions.push({ label: "Delete", tone: "danger", run: () => preview("Delete"), icon: <Icon name="trash-2" /> });
  return actions;
}
const eventTypes: Record<string, { verb: string; icon: IconName; tone?: "success" | "danger" }> = {
  consent_accepted: { verb: "accepted e-signing", icon: "badge-check" }, viewed: { verb: "opened it", icon: "eye" },
  created: { verb: "Created", icon: "file-plus-2" }, sent: { verb: "Sent", icon: "send" },
  recipient_completed: { verb: "signed", tone: "success", icon: "signature" },
  sealed: { verb: "Sealed, certificate ready", tone: "success", icon: "lock" },
  declined: { verb: "declined", tone: "danger", icon: "circle-x" },
};

/** One filter, two ways in: the Status facet holds several statuses, and a figure toggles its own. */
const statusFacet: FilterFacet = { name: "Status", label: "Status", anyLabel: "All 6 documents", multiple: true, options: figureData.map(figure => ({ value: figure.status, label: figure.name, hint: String(figure.value) })) };

export function CorsacDocuments() {
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState<Record<string, string>>({ Status: "" });
  const held = (filters.Status ?? "").split(",").filter(Boolean);
  const rows = data.documents.filter(doc => (!held.length || held.includes(doc.st))
    && `${doc.t} ${doc.signers.map(([name]) => name).join(" ")}`.toLowerCase().includes(query.toLowerCase()));
  const selection = useBulkSelect(rows.map(doc => doc.t));
  const live = rows.filter(doc => selection.has(doc.t) && doc.st === "pending").length;
  const deletable = selection.count - live;
  return <>
    <HeadBand composition="collection">
      <PageHeader title="Documents" description="Northwind Group · 6 documents · 2 out for signature · 1 declined needs your reply" actions={<>
        <Button onClick={() => preview("Start from a template")}><Icon name="layout-template" />Start from a template</Button>
        <Button variant="primary" onClick={() => preview("Upload document")}><Icon name="upload" />Upload document</Button>
      </>} />
      <ScopeLine icon={<Icon name="building-2" />} scope="Northwind Group">, every document you can see · live, last event 11:43</ScopeLine>
      <FiguresBand label="Document status">{figureData.map(figure => <Figure key={figure.status} name={figure.name} value={figure.value} unit={figure.unit} detail={figure.detail}
        tone={figure.status === "declined" ? "urgent" : "plain"} pressed={held.includes(figure.status)}
        onPress={() => setFilters({ Status: pressFacet(statusFacet, filters.Status ?? "", figure.status) })} />)}</FiguresBand>
    </HeadBand>
    <div className="acceptance-corsac-documents">
      <DetailLayout asideTitle="Audit trail" asideTitleHidden main={<BulkSelectionProvider selection={selection}>
        <Table caption="Documents" layout="fixed" toolbar={selection.count ? <BulkBar count={selection.count} total={rows.length} onClear={selection.clear}
          note={live ? `${live === 1 ? "1 is" : `${live} are`} out for signature: void ${live === 1 ? "it" : "them"} from ${live === 1 ? "its" : "their"} own page` : undefined}
          actions={[{ label: live && deletable ? `Delete ${deletable}` : "Delete", icon: <Icon name="trash-2" />, disabled: !deletable, onAction: () => preview("Delete") }]} /> : <ToolbarBand label="Filter documents">
            <SearchInput aria-label="Search by title or person" placeholder="Search by title or person" value={query} onValueChange={setQuery} />
            <FilterMenu facets={[statusFacet]} value={filters} onValueChange={setFilters} />
          </ToolbarBand>}>
          <THead><Tr><Th><PickAll aria-label="Select all documents" />Document</Th><Th width={200}>Signers</Th><Th width={160}>Status</Th><Th width={48} aria-label="Actions" /></Tr></THead>
          <TBody>{rows.map(doc => {
            const signed = doc.signers.filter(([, state]) => state === "signed").length;
            const state = status[doc.st];
            const href = documentHref(doc.t);
            return <Tr key={doc.t} picked={selection.has(doc.t)} href={href} onOpen={href ? undefined : () => preview(doc.t)}>
              <Td><IdentCell lead={<LogoTile kind="form" hue="grey" icon={<Icon name={fileIcon(doc.icon)} />} />} pick={<PickBox id={doc.t} aria-label={`Select ${doc.t}`} />}
                title={href ? <Link href={href}>{doc.t}</Link> : doc.t} titleText={doc.t}
                sub={doc.reason ? `${first(doc.signers[0][0])}: ${doc.reason}` : `Dana Whitfield · 15 Oct 2026 · ${doc.pages} pages`} /></Td>
              <Td><IdentCell lead={<AvatarStack size="md" people={doc.signers.map(([name, state]) => ({ name, hue: hueFor(people[name]), status: state === "none" ? undefined : state === "queued" ? "waiting" : state as AvatarStatus }))} />}
                title={doc.signers.length === 1 ? doc.signers[0][0] : doc.signers.map(([name]) => first(name)).join(" and ")}
                sub={[doc.order ? "In order" : doc.signers.length > 1 ? "In parallel" : "One signer", doc.cc ? `cc ${first(doc.cc)}` : ""].filter(Boolean).join(" · ")} /></Td>
              <Td><IdentCell title={<Chip tone={state.tone} icon={<Icon name={state.icon} />}>{state.label}</Chip>} sub={doc.st === "draft" ? `Not sent yet · ${doc.fields} fields` : doc.st === "declined" ? <>
                <Link href="#" onClick={event => { event.preventDefault(); preview("Reply"); }}>Reply</Link>{" "}<Link href="#" onClick={event => { event.preventDefault(); preview("New version"); }}>New version</Link>
              </> : `${signed} of ${doc.signers.length} signed${doc.st === "completed" ? " · sealed" : ""}`} /></Td>
              <Td><RowActions label={`Actions for ${doc.t}`} actions={documentActions(doc)} /></Td>
            </Tr>;
          })}{!rows.length && <TableEmpty columns={4} title="No matches" filtered />}</TBody>
        </Table>
      </BulkSelectionProvider>} aside={<Card>
        <CardHeader title="Audit trail" aside={<SyncState tone="saved" icon={<Icon name="shield-check" />}>Hash-chained</SyncState>} />
        <CardBody><Timeline variant="audit" order="descending" timeZone="Europe/London" now={{ at: "2026-10-15T11:43:36+01:00", label: "now 11:43", detail: "last event 11:43:36" }}>
          {data.events.slice(0, 8).map(([time, type, document, who, hash, note, own]) => {
            const event = eventTypes[type];
            const verb = own || event.verb;
            return <TimelineEvent key={hash} at={`2026-10-15T${time}+01:00`} by={who ? first(who) : undefined} title={who ? verb : note ? `${verb} ${note}` : verb}
              icon={<Icon name={event.icon} />} tone={event.tone} code={hash}>{document}</TimelineEvent>;
          })}
        </Timeline></CardBody>
        <CardFooter>The 8 newest events that changed a document's state. 54 in all on these 6 documents.</CardFooter>
      </Card>} />
    </div>
  </>;
}

const signers = ["Priya Raman", "Tobias Kerr"];
const book = ["Marcus Ellery", "Ines Moreau", "Samuel Achterberg"];
const signerHues = personHueMap([...signers, ...book].map(name => ({ id: people[name] })));
type FieldType = "signature" | "initials" | "date" | "name" | "email" | "text" | "checkbox";
const fieldTypes: { type: FieldType; label: string; icon: IconName }[] = [
  { type: "signature", label: "Signature", icon: "signature" }, { type: "initials", label: "Initials", icon: "pen-line" },
  { type: "date", label: "Date", icon: "calendar" }, { type: "name", label: "Name", icon: "user-round" },
  { type: "email", label: "Email", icon: "at-sign" }, { type: "text", label: "Text", icon: "text-cursor-input" }, { type: "checkbox", label: "Checkbox", icon: "square-check" },
];
/** The order form's two pages, painted only so the page strip has something to show; the paper canvas beside it stays Corsac's own. */
const orderForm: PdfDocument = { id: "q4-renewal-order-form", pages: [{ width: 595, height: 842 }, { width: 595, height: 842 }] };
const loadOrderForm: PdfPageLoader = index => ({ ...orderForm.pages[index]!, render(canvas, scale) {
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Canvas unavailable");
  const roles = getComputedStyle(window.document.documentElement);
  const role = (name: string) => roles.getPropertyValue(name).trim();
  context.scale(scale, scale);
  context.fillStyle = role("--fx-surface"); context.fillRect(0, 0, 595, 842);
  context.fillStyle = role("--fx-muted"); context.font = "9px sans-serif";
  context.fillText("NORTHWIND GROUP LTD", 74, 70); context.fillText(`Page ${index + 1} of 2`, 480, 70);
  context.fillStyle = role("--fx-ink");
  if (index === 1) { context.font = "14px serif"; context.fillText("4. Terms. The Master Services Agreement governs this Order Form.", 74, 120); return; }
  context.font = "700 24px serif"; context.fillText("Q4 Renewal Order Form", 74, 120);
  context.font = "13px serif";
  ["Order Form under the Master Services Agreement between", "Northwind Group Ltd and Lumenworks Studio Ltd.", "", "1. Subscription. Platform licence, 250 seats.", "2. Fees. GBP 84,000 per year, invoiced annually.", "3. Support. Priority support, four-hour response."]
    .forEach((line, row) => context.fillText(line, 74, 160 + row * 22));
  context.strokeStyle = role("--fx-muted"); context.lineWidth = 1;
  for (const y of [695, 788]) for (const [x, width] of [[74, 202], [393, 128]]) { context.beginPath(); context.moveTo(x!, y); context.lineTo(x! + width!, y); context.stroke(); }
} });
const fieldOf = (type: string | number | boolean) => fieldTypes.find(field => field.type === type);
const fieldLabel = (type: string | number | boolean) => fieldOf(type)?.label ?? String(type);
/** A signer's fields by kind, in the order first placed, counted as the lab counts them ("2 Signature"). */
const signerFields = (name: string) => {
  const counts = new Map<string | number | boolean, number>();
  for (const field of data.fields) if (field[0] === name) counts.set(field[1], (counts.get(field[1]) ?? 0) + 1);
  return [...counts].map(([type, count]) => ({ label: `${count > 1 ? `${count} ` : ""}${fieldLabel(type)}`, icon: <Icon name={fieldOf(type)?.icon ?? "file"} /> }));
};

export function CorsacBuilder() {
  const [placing, setPlacing] = useState(signers[0]);
  const [order, setOrder] = useState("parallel");
  const [page, setPage] = useState(1);
  return <>
    <HeadBand composition="workspace">
      <PageHeader title="Q4 Renewal Order Form, Lumenworks" state={<Chip tone="quiet" icon={<Icon name="circle-dashed" />}>Draft</Chip>} description="2 pages · 7 fields for 2 signers · changes save automatically"
        actions={<><Button onClick={() => preview("Preview as signer")}><Icon name="eye" />Preview as signer</Button><RowActions label="More document actions" actions={[
          { label: "Save as template", run: () => preview("Save as template"), icon: <Icon name="layout-template" /> }, { label: "Delete draft", tone: "danger", run: () => preview("Delete draft"), icon: <Icon name="trash-2" /> },
        ]} /></>} />
    </HeadBand>
    <div className="acceptance-corsac-builder">
      <Workspace startLabel="Fields" endLabel="Signers" canvasLabel="Q4 Renewal Order Form, Lumenworks"
        startActions={<Button size="xs" onClick={() => preview("Detect fields")}><Icon name="sparkles" />Detect fields</Button>}
        endCount={2} endActions={<Button size="sm" onClick={() => preview("Add recipient")}><Icon name="user-plus" />Add recipient</Button>} start={<>
        <MachineLine by="Detected" icon={<Icon name="sparkles" />}>7 fields from the page layout · 11:43 · check each before sending</MachineLine>
        <SubHead>Placing for</SubHead>
        <OptionList label="Placing for" value={placing} onValueChange={setPlacing} items={signers.map(name => ({ value: name, label: name,
          icon: <Avatar name={name} size="sm" hue={signerHues.get(people[name])} />, hint: `${data.fields.filter(field => field[0] === name).length} fields` }))} />
        <CardSep />
        {fieldTypes.map(field => <PaletteItem key={field.type} label={field.label} icon={<Icon name={field.icon} />} onInsert={() => preview(`${field.label}, ${placing}`)} />)}
        <CardFooter>Pick a signer, then click where the field goes on the page.</CardFooter>
      </>} canvas={<>
        <div className="acceptance-builder-canvas"><PdfThumbnails document={orderForm} loadPage={loadOrderForm} label="Q4 Renewal Order Form" page={page} onPageChange={setPage}
          detail={number => number === 1 ? `${data.fields.length} fields` : "No fields"} />
        <Card>
          <CardHeader title="Q4 Renewal Order Form" subtitle={`NORTHWIND GROUP LTD · Page ${page} of 2`} />
          <CardBody reading>
            <Alert tone="plain" size="sm" live="off" title="Corsac's own paper canvas (.stage, .paper)">Order Form under the Master Services Agreement between Northwind Group Ltd and Lumenworks Studio Ltd.</Alert>
            <Facts items={[
              { label: "1. Subscription", value: "Platform licence, 250 seats, for the period 1 January to 31 December 2027." },
              { label: "2. Fees", value: "GBP 84,000 per year, invoiced annually in advance. Additional seats are GBP 336 each, pro-rated." },
              { label: "3. Support", value: "Priority support with a four-hour response target during UK business hours." },
              { label: "Signature, Northwind Group", value: "Date" }, { label: "Signature, counterparty", value: "Date" },
            ]} />
          </CardBody>
          <CardBody size="sm">
            <Alert tone="plain" size="sm" live="off" title="Corsac's own positioned fields (.pfield)">
              {data.fields.map(([name, type, , , , , required], index) => `${index ? " · " : ""}${name}: ${fieldLabel(type)}${required ? ", required" : ""}`).join("")}
            </Alert>
            <Alert tone="plain" size="sm" live="off" title="Corsac's own field toolbar (.floatbar)">Selected field: Initials, Priya Raman · Required · Delete this field</Alert>
          </CardBody>
        </Card></div>
      </>} end={<>
        <Segmented label="Signing order" value={order} onValueChange={setOrder} options={[{ value: "parallel", label: "In parallel", icon: <Icon name="users" /> }, { value: "order", label: "In order", icon: <Icon name="list-ordered" /> }]} />
        <div className="acceptance-signer-tiles">{signers.map(name => <SignerTile key={name} name={name} detail={people[name]} hue={signerHues.get(people[name])!} chosen={name === placing} fields={signerFields(name)}
          actions={<IconButton variant="ghost" aria-label={`Remove ${name}`} onClick={() => preview(`Remove ${name}`)}><Icon name="x" /></IconButton>} />)}</div>
        <Button variant="dashed" block leading={<Icon name="plus" />} onClick={() => preview("I sign too (Dana Whitfield)")}>I sign too (Dana Whitfield)</Button>
        <CardSep />
        <CardHeader title="Address book" aside="3 of 5 contacts" />
        <List variant="dense" label="Address book">{book.map(name => <ListItem key={name} title={name} sub={people[name]} lead={<Avatar name={name} size="md" hue={signerHues.get(people[name])} />}
          trail={<IconButton variant="ghost" aria-label={`Add ${name}`} onClick={() => preview(`Add ${name}`)}><Icon name="plus" /></IconButton>} />)}</List>
        <CardFooter actions={<Button variant="primary" onClick={() => preview("Send for signature")}><Icon name="send" />Send for signature</Button>}>
          <IdentCell title="Ready to send" sub={<>7 fields, 6 required<br />{order === "order" ? "To Priya Raman, then Tobias Kerr" : "To Priya Raman and Tobias Kerr, in parallel"}</>} />
        </CardFooter>
      </>} />
      <LibraryGaps fixture="The paper canvas, positioned fields and field toolbar are Corsac's own, so their placeholders carry the fixture's text." />
    </div>
  </>;
}
