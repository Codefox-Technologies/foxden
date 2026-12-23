import { useEffect, useState } from "react";
import { TopBar, Breadcrumbs, SyncState, HeadBand, ScopeLine, SectionHead, KeyFacts, Facts, SettingsGroup, SettingsRow, CopyRow, SuiteManagedRow } from "@brand/react/Frame";
import { PageHeader } from "@brand/react/feedback";
import { HeadActions } from "@brand/react/HeadActions";
import { Button, Chip, Select } from "@brand/react/controls";
import { Switch } from "@brand/react/Choice";
import { Icon } from "@brand/react/icons";
import { Person } from "@brand/react/Avatar";
import { FiguresBand, Figure } from "@brand/react/Figures";
import { Table, THead, TBody, Tr, Th, Td } from "@brand/react/Table";
import { UpdateMark } from "@brand/react/Updates";
import { Force, InUse, Page, Section, Specimen } from "../kit";
import { Preview } from "../examples";

const trail = [{ label: "Documents", href: "/frame-kit" }, { label: "Northwind", href: "/frame-kit" }, { label: "Legal", href: "/frame-kit" }, { label: "Renewals", href: "/frame-kit" }, { label: "Mutual NDA, Lumenworks", href: "/frame-kit" }, { label: "Signatures" }];
const facts = [{ label: "Created", value: "15 Oct 2026, 11:42" }, { label: "Pages", value: 2 }, { label: "Fields", value: "4 (2 filled)" }, { label: "Signing", value: "Parallel" }, { label: "Expires", value: "Never" }, { label: "Reference", value: null }];
const keyFacts = [{ label: "Owner", value: <Person name="Dana Whitfield" size="xs" /> }, { label: "Sent", value: "15 Oct 2026", sub: "11:42" }, { label: "Signatures", value: "1 of 2", figure: true, sub: "Priya signed at 11:42" }, { label: "Waiting on", value: "Marcus Ellery", sub: "Viewed at 11:43, 2 fields to fill" }, { label: "Audit trail", value: "12 events", href: "#document-facts", sub: "Hash-chained" }];

/** A save that failed: Retry saves again, and the state moves through saving to saved. */
function RetrySpecimen() {
  const [tone, setTone] = useState<"error" | "busy" | "saved">("error");
  useEffect(() => {
    if (tone !== "busy") return;
    const timer = setTimeout(() => setTone("saved"), 1200);
    return () => clearTimeout(timer);
  }, [tone]);
  return <SyncState tone={tone} at="11:43" action={tone === "error" ? <Button size="xs" onClick={() => setTone("busy")}>Retry</Button> : undefined} />;
}
function SettingsExample() {
  const [digest, setDigest] = useState(true);
  return <SettingsGroup title="Meeting notifications" description="Choose what reaches you after a meeting.">
    <SettingsRow id="frame-digest" label="Weekly digest" hint="One email on Monday with your meetings and outstanding actions." control={<Switch checked={digest} onCheckedChange={setDigest} />} />
    <SettingsRow id="frame-retention" label="Keep recordings" hint="Recordings are deleted after this period." control={<Select defaultValue="90"><option value="30">30 days</option><option value="90">90 days</option><option value="365">1 year</option></Select>} />
    <SettingsRow label="Calendar connection" hint="Review which meetings the assistant joins." icon={<Icon name="calendar" />} href="/frame-kit">Connected</SettingsRow>
    <CopyRow label="Calendar address" value="https://calendar.example/northwind/meetings" hint="Share this address with your calendar application." />
    <SettingsRow label="Remove calendar" hint="Future meetings will no longer be imported." tone="danger" control={<Button size="sm" variant="danger">Remove calendar</Button>} />
  </SettingsGroup>;
}

const HEAD_BANDS = [
  { composition: "overview", title: "Good morning, Dana", description: "12 conversations open, 3 unassigned, and 2 replies past the hour.", scope: "Everything you can see", rest: "across 4 inboxes, as of 09:12" },
  { composition: "collection", title: "Forms", description: "9 forms, 6 published, 2 drafts and 1 closed.", scope: "All 9 forms", rest: "in this workspace, counted to 10:19 today" },
  { composition: "record", title: "Mutual NDA, Lumenworks", description: "Out for signature: Priya has signed, Marcus has not opened it yet.", scope: "2 signers", rest: "in parallel, sent 15 Oct at 11:42" },
  { composition: "workspace", title: "Q4 renewal order form", description: "A draft with 4 pages and 23 fields, last changed by Tobias.", scope: "Draft", rest: "saved 11:43, not yet published" },
] as const;

export function FrameKitPage() {
  return <Page title="Page frame" lede="The bar says where you are. The head says what this page counts, and the facts say what happens next.">
    <InUse>
      <Section title="A document awaiting signatures" lede="The record composition from Corsac: page bar, state, key facts and the document's detail list.">
        <Specimen wide caption="Mutual NDA, Lumenworks"><div className="sr-stack" style={{ gap: 0 }}>
          <TopBar crumbs={[{ label: "Documents", href: "/frame-kit" }, { label: "Mutual NDA, Lumenworks" }]} sync={<SyncState tone="saved" at="11:43" />} />
          <HeadBand composition="record"><PageHeader title="Mutual NDA, Lumenworks" state={<Chip tone="info" icon={<Icon name="arrow-up-right" />}>Out for signature</Chip>} description="Signing in parallel, 2 pages and 4 fields." actions={<Button>Download original</Button>} /><KeyFacts items={keyFacts} columns={5} /></HeadBand>
          <div className="sr-grid" style={{ padding: 20 }}><div id="document-facts" className="sr-stack"><SectionHead title="Document" ruled /><Facts items={facts} /></div><SettingsGroup title="Signing reminders" description="Keep the document moving without sending another invitation."><SettingsRow id="frame-reminder" label="Automatic reminders" hint="Remind unsigned recipients after 3 days." control={<Switch defaultChecked />} /><SettingsRow label="Marcus Ellery" hint="Viewed at 11:43, not yet signed." control={<Button size="sm">Resend invite</Button>} /></SettingsGroup></div>
        </div></Specimen>
        <Specimen wide caption="Collection: the same frame around scope and figures"><HeadBand composition="collection"><PageHeader title="Forms" description="9 forms, 6 published, 2 drafts and 1 closed." actions={<Button variant="primary">New form</Button>} /><ScopeLine icon={<Icon name="info" />} scope="All 9 forms">in this workspace, counted to 10:19 today</ScopeLine><FiguresBand label="Forms in this workspace"><Figure name="Responses, last 7 days" value="58" /><Figure name="Live forms" value="6" /><Figure name="Unfinished drafts" value="29" /></FiguresBand></HeadBand></Specimen>
      </Section>
    </InUse>
    <Section title="TopBar" lede="The bar across the top of every page: where you are, whether your work is saved, and the page's actions. On a phone the trail shortens to the page name and a link back.">
      <Specimen wide caption="A published form, with its state beside sync and actions"><TopBar crumbs={[{ label: "Forms", href: "/forms" }, { label: "Customer experience survey Q3", href: "/frame-kit" }, { label: "Summary" }]} sync={<SyncState tone="saved" at="11:43" />} status={<Chip tone="success" icon={<Icon name="check-circle" />}>Published v1</Chip>} actions={<Button size="sm">View responses</Button>} /></Specimen>
      <Specimen wide caption="A workspace saving changes"><TopBar crumbs={[{ label: "Documents", href: "/frame-kit" }, { label: "Q4 renewal order form, Lumenworks" }]} sync={<SyncState tone="busy" />} actions={<Button size="sm">Preview</Button>} /></Specimen>
    </Section>
    <Section title="Breadcrumbs" lede="The trail from the product's root to the page you are on. A long trail folds its middle into a menu, so the root and the current page always stay in view.">
      <div className="sr-grid">
        <Specimen caption="Root only"><Breadcrumbs items={[{ label: "Forms" }]} /></Specimen>
        <Specimen caption="Two levels"><Breadcrumbs items={trail.slice(0, 2)} /></Specimen>
        <Specimen caption="Four levels"><Breadcrumbs items={trail.slice(0, 4)} /></Specimen>
        <Specimen caption="Many levels"><Breadcrumbs items={trail} /></Specimen>
        <Specimen caption="Narrow, with a long current name"><div style={{ width: "100%", maxWidth: 260 }}><Breadcrumbs items={[...trail.slice(0, 3), { label: "Customer experience research and service renewal for the Northwind team" }]} /></div></Specimen>
        {["hover", "focus", "pressed"].map(state => <Specimen key={state} caption={`Overflow trigger: ${state}`}><Force state={state} target=".fx-crumb-more"><Breadcrumbs items={trail} /></Force></Specimen>)}
      </div>
    </Section>
    <Section title="SyncState" lede="Says whether changes are saved, saving, live or failed, and when. Put it in the top bar of anything people edit; a failure offers a retry.">
      <div className="sr-grid"><Specimen caption="Saved"><SyncState tone="saved" at="11:43" /></Specimen><Specimen caption="Busy"><SyncState tone="busy" /></Specimen><Specimen caption="Live"><SyncState tone="live">1 call live</SyncState></Specimen><Specimen caption="Error with retry"><RetrySpecimen /></Specimen><Specimen caption="Custom message and icon"><SyncState tone="saved" icon={<Icon name="check-circle" size={14} />}>Hash-chained audit trail</SyncState></Specimen></div>
    </Section>
    <Section title="HeadBand" lede="The tinted band at the top of a page that holds its title, scope and figures. Choose the composition that matches the page: an overview, a collection, a record or a workspace.">
      {HEAD_BANDS.map(({ composition, title, description, scope, rest }) => <Specimen wide key={composition} caption={composition}><HeadBand composition={composition}><PageHeader title={title} description={description} /><ScopeLine icon={<Icon name="info" />} scope={scope}>{rest}</ScopeLine></HeadBand></Specimen>)}
    </Section>
    <Section title="PageHeader" lede="A page's title, description, status and main actions. Keep the larger overview size for a product's home page.">
      <Specimen wide caption="Overview title and meeting metadata"><PageHeader size="overview" title="Northwind product review" description="Decisions and commitments from yesterday's meeting." state={<Chip tone="success" icon={<Icon name="check" />}>Ready</Chip>} meta={[{ icon: <Icon name="calendar" />, label: "14 October 2026" }, { icon: <Icon name="clock" />, label: "42 minutes" }, { label: <Person name="Priya Raman" size="xs" /> }]} actions={<Button>Open transcript</Button>} /></Specimen>
      <Specimen caption="Narrow: title gives room to its chip"><div style={{ width: "100%", maxWidth: 320 }}><PageHeader title="Customer experience survey Q3, Northwind Outdoor" description="Responses from the autumn customer research programme." state={<Chip tone="success">Published</Chip>} /></div></Specimen>
    </Section>
    <Section title="HeadActions" lede="A page head's actions: the primary always in sight and last; under a 600px head the secondaries fold behind one More button into a panel, each drawn once, so a form keeps its state and a dialog's trigger its dialog.">
      <Specimen wide caption="Wide: every action inline"><PageHeader title="New site openings" description="Cold: an email, a call, a LinkedIn note and a last email." actions={<HeadActions primary={<Button variant="primary">Add people</Button>}><Button>Pause</Button><Button>Share</Button><Button>Edit</Button></HeadActions>} /></Specimen>
      <Specimen caption="Under 600px: the primary and More"><div style={{ width: "100%", maxWidth: 360 }}><PageHeader title="New site openings" description="Cold outreach." actions={<HeadActions primary={<Button variant="primary">Add people</Button>}><Button>Pause</Button><Button>Share</Button><Button>Edit</Button></HeadActions>} /></div></Specimen>
    </Section>
    <Section title="UpdateMark" lede="The product's own logo mark, resolved by registry id (packages/brand/react/product-marks.ts), for the update banner and the Version row. A product with no mark of its own draws the resting suite fox, never a letter."><Specimen caption="A product with a mark"><Preview of="Updates/UpdateMark" /></Specimen><Specimen caption="A product with none (the suite fox)"><UpdateMark app="library" /></Specimen></Section>
    <Section title="UpdateBanner" lede="The notice a signed-in person sees once after the install moves to a new build: Updated to version 0.2.0.139, released today at 11:45 AM. It reads the product's health route, remembers the build per person, and only the first visit records without speaking, so nothing shows here until a build has changed."><Specimen caption="Mounted once in the signed-in shell (held back in the showroom)"><Preview of="Updates/UpdateBanner" /></Specimen></Section>
    <Section title="UpdatesPanel" lede="Settings > Updates: the running version, whether a newer one is published, and the automatic-updates switch (read-only where the updater sidecar owns it, with the foxden update command). It reads the product's admin route, so the showroom shows its unreachable state."><Specimen wide caption="Without a server to ask"><Preview of="Updates/UpdatesPanel" /></Specimen></Section>
    <Section title="ScopeLine" lede="One line under a title that says what is counted and how fresh it is, such as all 9 forms counted at 10:19."><Specimen caption="With an icon"><ScopeLine icon={<Icon name="info" />} scope="All 9 forms">in this workspace, responses counted to 10:19 today</ScopeLine></Specimen><Specimen caption="Context that opens with a comma"><ScopeLine icon={<Icon name="users" />} scope="Whole sales team">, Codefox Services pipeline · live, updated 11:42</ScopeLine></Specimen><Specimen caption="Narrow, without an icon"><div style={{ width: "100%", maxWidth: 240 }}><ScopeLine scope="132 responses">from 1 September to 15 October, including 3 awaiting spam review</ScopeLine></div></Specimen></Section>
    <Section title="SectionHead" lede="Names one part of a long page, with an optional count, a short aside and its own actions."><Specimen wide caption="Title, count and actions, with a soft rule"><SectionHead title="At a glance" count={132} aside="Volume, loyalty and drop-off across all four pages" actions={<Button size="sm">Export CSV</Button>} ruled /></Specimen><Specimen caption="Narrow, empty section"><div style={{ width: "100%", maxWidth: 260 }}><SectionHead as="h3" title="Outstanding commitments from the product review" count={0} aside="No actions are waiting on you." /></div></Specimen></Section>
    <Section title="KeyFacts" lede="The few facts that say where a record stands and what happens next: owner, dates, signatures and who it waits on. An urgent fact carries an icon and words, never colour alone.">
      <Specimen wide caption="Record facts"><KeyFacts items={keyFacts} columns={5} /></Specimen>
      <div className="sr-grid"><Specimen caption="Urgent and attention"><KeyFacts columns={2} items={[{ label: "Overdue signatures", value: 2, tone: "urgent", figure: true, sub: "Due yesterday" }, { label: "Awaiting review", value: 3, tone: "attention", figure: true, href: "#document-facts" }]} /></Specimen><Specimen caption="Narrow with a missing value"><div style={{ width: "100%", maxWidth: 300 }}><KeyFacts items={[{ label: "Caller", value: "+44 7700 900412", mono: true }, { label: "Line", value: "Northwind Outdoor support and customer renewals" }, { label: "Owner", value: null }]} /></div></Specimen>{["hover", "focus"].map(state => <Specimen key={state} caption={`Go link: ${state}`}><Force state={state}><KeyFacts items={[{ label: "Audit trail", value: "12 events", href: "#document-facts" }]} /></Force></Specimen>)}</div>
    </Section>
    <Section title="Facts" lede="A record's details as labels and values, in one column or two. A missing value says Not set rather than leaving a gap."><Specimen wide caption="Two columns"><Facts items={facts} columns={2} /></Specimen><Specimen caption="One column, narrow"><div style={{ width: "100%", maxWidth: 320 }}><Facts items={facts} /></div></Specimen></Section>
    <Section title="SettingsRow" lede="One setting: its name, what it does and the control that changes it. A row can also open a settings page of its own, or mark a destructive action in red."><div className="sr-grid">{["hover", "focus", "pressed"].map(state => <Specimen key={state} caption={`Link row: ${state}`}><Force state={state}><SettingsRow label="Recording settings" hint="Manage retention and downloads." href="/frame-kit" /></Force></Specimen>)}<Specimen caption="Dense value row"><SettingsRow label="Dana Whitfield" hint="Workspace administrator" dense>Active</SettingsRow></Specimen><Specimen caption="Disabled control"><SettingsRow label="Organisation digest" hint="Managed by your administrator." control={<Switch aria-label="Organisation digest" disabled defaultChecked />} /></Specimen></div></Section>
    <Section title="SettingsGroup" lede="A card of related settings under one title. On a narrow screen each control moves below its label. A table placed directly in a group runs flush to its edges: the group is its card."><Specimen wide caption="A working settings group"><SettingsExample /></Specimen><Specimen wide caption="A group holding a table"><SettingsGroup title="People" description="Managed in Codefox Admin; read-only here."><Table caption="People" stack><THead><Tr><Th>Person</Th><Th>Role</Th></Tr></THead><TBody><Tr><Td><Person name="Priya Raman" detail="priya@northwind.example" /></Td><Td>Admin</Td></Tr><Tr><Td><Person name="Marcus Ellery" detail="marcus@northwind.example" /></Td><Td>Member</Td></Tr></TBody></Table></SettingsGroup></Specimen><Specimen caption="Narrow group"><div style={{ width: "100%", maxWidth: 320 }}><SettingsGroup title="Recording preferences" description="Applied to future meetings."><SettingsRow id="frame-narrow" label="Share summaries with everyone invited to the meeting" hint="Guests receive a link after the summary is ready." control={<Switch defaultChecked />} /></SettingsGroup></div></Specimen></Section>
    <Section title="SuiteManagedRow" lede="A setting the whole suite shares, shown read-only with where to change it. A product draws it instead of a second editable copy while the suite value is present, and keeps its own control when it runs alone."><Specimen caption="Set in Admin"><SettingsGroup><SuiteManagedRow label="Sign-in domains" value="northwind.example" href="https://admin.example.test/setup" /></SettingsGroup></Specimen><Specimen caption="No link to follow"><SettingsGroup><SuiteManagedRow label="AI" value="Through the gateway" /></SettingsGroup></Specimen></Section>
    <Section title="CopyRow" lede="A settings row whose value people copy, such as a calendar feed or a signing link."><Specimen caption="Copyable value"><SettingsGroup><CopyRow label="Calendar feed" value="https://calendar.example/northwind/meetings/team/product-reviews" /></SettingsGroup></Specimen></Section>
    <Section title="Breadcrumbs on their own" lede="FrameBreadcrumbs holds Breadcrumbs without the rest of Frame, for a page that needs only the trail. Frame re-exports it, so both imports draw the same component.">
      <Specimen caption="From FrameBreadcrumbs"><Preview of="FrameBreadcrumbs/Breadcrumbs" /></Specimen>
    </Section>
  </Page>;
}
