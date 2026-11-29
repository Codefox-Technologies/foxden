import { useMemo, useState } from "react";
import { Face } from "@brand/react/Marks";
import { thingsGroup, type Thing } from "@brand/react/Things";
import { Person } from "@brand/react/Avatar";
import { Chip, Select } from "@brand/react/controls";
import { HeadBand, ScopeLine } from "@brand/react/Frame";
import { PageHeader } from "@brand/react/feedback";
import { Icon } from "@brand/react/icons";
import { IdentCell, Table, TBody, Td, Th, THead, Tr } from "@brand/react/Table";
import { ToggleButton } from "@brand/react/Toggle";
import { PERSON_HUES } from "@brand/react/person-hues";
import type { RailGroup } from "@brand/react/Rail";
import { InUse, Page, Section, Specimen } from "../kit";
import { Usage } from "../documentation";
import type { PageProps } from "./index";

/** A fictional company's mark, drawn here so the logo plate has a logo to hold. */
const NORTHWIND_LOGO = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M3 19 10 6l4 7 2-3 5 9z" fill="#2f5d50"/><circle cx="17" cy="6" r="2" fill="#c98a2e"/></svg>')}`;

type Client = Thing & { owner: string; ownerHue: (typeof PERSON_HUES)[number]; when: string; what: string; room: { word: string; tone: "success" | "warning" | "info" | "quiet"; icon: "check-circle" | "clock" | "eye" | "file-pen-line" } | null };
const room = {
  open: { word: "Open", tone: "success", icon: "check-circle" },
  waiting: { word: "Visitor waiting", tone: "warning", icon: "clock" },
  reading: { word: "Reading now", tone: "info", icon: "eye" },
  draft: { word: "Draft", tone: "quiet", icon: "file-pen-line" },
} as const;
const CLIENTS: Client[] = [
  ["Northwind Outdoor", "Priya Raman", "azure", "18 min ago", "A visitor opened Proposal v3", room.reading, NORTHWIND_LOGO],
  ["Lumenworks", "Dana Whitfield", "rose", "1 h ago", "Dana edited Discovery notes", null],
  ["Halcyon Health", "Marcus Ellery", "green", "2 h ago", "Marcus uploaded the SOW draft", room.open],
  ["Verde Mobility", "Priya Raman", "azure", "Yesterday", "Priya published the October report", room.open],
  ["Tidewater Freight", "Dana Whitfield", "rose", "29 Oct", "Dana uploaded Brochure v2", room.draft],
  ["Kestrel Labs", "Marcus Ellery", "green", "28 Oct", "A visitor asked to enter", room.waiting],
  ["Juniper Dental", "Priya Raman", "azure", "27 Oct", "Priya added Call notes", null],
  ["Orchard Lane Bakery", "Dana Whitfield", "rose", "22 Oct", "Dana edited the scope draft", null],
  ["Brightwater Energy", "Marcus Ellery", "green", "20 Oct", "Marcus edited Pricing", room.draft],
  ["Copperfield Legal", "Priya Raman", "azure", "16 Oct", "Priya added Meeting notes", null],
  ["Saltmarsh Studio", "Dana Whitfield", "rose", "12 Oct", "The room expired", null],
  ["Meridian Credit Union", "Marcus Ellery", "green", "6 Oct", "Marcus added the intro call", null],
].map(([label, owner, ownerHue, when, what, state, logo]) => ({
  href: `#/things-kit?client=${encodeURIComponent(label as string)}`, label: label as string, party: "company" as const, logo: (logo as string | undefined) ?? null,
  owner: owner as string, ownerHue: ownerHue as Client["ownerHue"], when: when as string, what: what as string, room: state as Client["room"],
}));
const ALL = "#/things-kit?client=all";
const PINNED = [CLIENTS[1]!.href, CLIENTS[0]!.href];
const RECENT = [CLIENTS[2]!.href, CLIENTS[5]!.href, CLIENTS[3]!.href, CLIENTS[6]!.href, CLIENTS[4]!.href];

/** The group as the rail draws it: the shipped rail classes, still, so the page can hold it. */
function RailSpecimen({ group }: { group: RailGroup }) {
  return <div className="fx-rail sr-rail-specimen"><nav className="fx-rail-nav" aria-label={`${group.label}, as the rail draws it`}>
    <div className="fx-rail-group-label">{group.label}</div>
    {group.items.map(item => <a key={item.href} href={item.href} className={`fx-rail-link${item.active ? " fx-rail-link-active" : ""}`} aria-current={item.active ? "page" : undefined}>
      <span className="fx-rail-icon">{item.icon}</span><span className="fx-rail-label">{item.label}</span>
    </a>)}
  </nav></div>;
}

function ClientsPage() {
  return <div style={{ display: "grid", gap: 0, minWidth: 0 }}>
    <HeadBand composition="collection">
      <PageHeader title="Clients" description={`${CLIENTS.length} client spaces · 1 needs you · 4 rooms open or in draft`} />
      <ScopeLine icon={<Icon name="building-2" />} scope="Client spaces">one for each client in Fennec, open to everyone in the organisation · sample data</ScopeLine>
    </HeadBand>
    <Table caption="Clients">
      <THead><Tr><Th>Client</Th><Th>Owner</Th><Th>Last activity</Th><Th>Room</Th></Tr></THead>
      <TBody>{CLIENTS.map(client => <Tr key={client.href}>
        <Td><IdentCell lead={<Face name={client.label} logo={client.logo} />} title={client.label} /></Td>
        <Td><Person name={client.owner} hue={client.ownerHue} size="sm" /></Td>
        <Td>{client.what}<div className="fx-hint">{client.when}</div></Td>
        <Td>{client.room ? <Chip tone={client.room.tone} size="sm" icon={<Icon name={client.room.icon} />}>{client.room.word}</Chip> : <span className="fx-hint">No room</span>}</Td>
      </Tr>)}</TBody>
    </Table>
  </div>;
}

function TheCap() {
  const [current, setCurrent] = useState(CLIENTS[9]!.href);
  const [pins, setPins] = useState(PINNED);
  const { group, destinations } = useMemo(() => thingsGroup({ label: "Clients", plural: "clients", things: CLIENTS, pinned: pins, recent: RECENT, current, allHref: ALL }), [pins, current]);
  return <div className="sr-row" style={{ alignItems: "flex-start", gap: 24 }}>
    <Specimen caption="Pinned, then recent, the current one past the cap"><RailSpecimen group={group} /></Specimen>
    <Specimen caption="Change what the person did">
      <div style={{ display: "grid", gap: 12, maxWidth: 360 }}>
        <ToggleButton pressed={pins.includes(CLIENTS[0]!.href)} onPressedChange={on => setPins(on ? [...PINNED] : [CLIENTS[1]!.href])}>Northwind Outdoor pinned</ToggleButton>
        <label className="fx-hint" style={{ display: "grid", gap: 4 }}>The page open now
          <Select value={current} onChange={event => setCurrent(event.target.value)}>{CLIENTS.map(client => <option key={client.href} value={client.href}>{client.label}</option>)}</Select>
        </label>
        <p className="fx-hint" role="status">The rail draws {group.items.length - 1} of {CLIENTS.length}; Ctrl K holds all {destinations.length - 1}, and none of them takes a g letter.</p>
      </div>
    </Specimen>
  </div>;
}

export function ThingsKitPage(_: PageProps) {
  const plain = thingsGroup({ label: "Clients", plural: "clients", things: CLIENTS, pinned: PINNED, recent: RECENT, current: CLIENTS[0]!.href, allHref: ALL });
  return <Page title="Groups of things" lede="A rail group of an organisation's many companies, people or spaces: faces, capped to what you pinned and used last, and one row to all of them.">
    <InUse>
      <Section title="Clients in the rail and on their page" lede="Twelve client spaces: the rail shows the two pinned and four most recent with their faces, then All clients. The page lists every one with the same face, its owner, its last activity and its room.">
        <div className="sr-row" style={{ alignItems: "flex-start" }}>
          <Specimen caption="The rail, on Northwind Outdoor"><RailSpecimen group={plain.group} /></Specimen>
        </div>
        <Specimen wide caption="All clients, the page its last row opens (sample data, 3 November 2026)"><ClientsPage /></Specimen>
      </Section>
    </InUse>
    <Section title="Face" lede="A company's face is its logo on a small white plate, or its initials white on its stored hue, square; a person is round. The rail and the table draw the same face, so a company looks the same everywhere.">
      <div className="sr-grid">
        <Specimen caption="Five hues, on paper"><div className="sr-row">{PERSON_HUES.map(hue => <Face key={hue} name="Lumenworks Group" hue={hue} label={`Lumenworks Group, ${hue}`} />)}</div></Specimen>
        <Specimen caption="On the rail, 20px"><div className="fx-rail sr-rail-specimen" style={{ width: "auto" }}><div className="sr-row">{PERSON_HUES.map(hue => <Face key={hue} name="Halcyon Health" hue={hue} size="rail" label={`Halcyon Health, ${hue}`} />)}<Face name="Northwind Outdoor" logo={NORTHWIND_LOGO} size="rail" label="Northwind Outdoor" /></div></div></Specimen>
        <Specimen caption="A logo on its plate, and a person"><div className="sr-row"><Face name="Northwind Outdoor" logo={NORTHWIND_LOGO} label="Northwind Outdoor" /><Face name="Priya Raman" kind="person" hue="azure" label="Priya Raman" /><Face name="Priya Raman" kind="person" hue="azure" size="rail" label="Priya Raman, rail size" /></div></Specimen>
        <Specimen caption="The hue follows the record id, so a rename keeps it"><div className="sr-row"><Face name="Kestrel Labs" hueKey="spc_7Q2" label="Kestrel Labs" /><Face name="Kestrel Laboratories" hueKey="spc_7Q2" label="Kestrel Laboratories, renamed" /></div></Specimen>
      </div>
    </Section>
    <Section title="The cap" lede="Pinned rows first, then the most recently used, six in all; the page you are on is always shown; then All clients and its total. No counts, no dots and no g letters on these rows: they change as people work.">
      <TheCap />
      <Usage label="thingsGroup usage" code={`import { thingsGroup } from "@brand/react/Things";
import { Rail } from "@brand/react/Rail";
import { SuiteKeys } from "@brand/react/CommandPalette";

// The organisation names the group; the person's pins and recents come from the product.
const clients = thingsGroup({ label: type.plural, plural: type.plural.toLowerCase(), things, pinned, recent, current: pathname, allHref: \`/spaces/\${type.key}\` });
<Rail groups={[...fixed, clients.group]} goKeys … />
// After a block of the product's own (a page tree): a RailSection, in the rail's order inside the nav that scrolls.
<Rail groups={[...fixed, { id: "spaces", section: ({ collapsed }) => (collapsed ? null : <PageTree … />) }, clients.group]} goKeys … />
<SuiteKeys destinations={[...fixed.flatMap(g => g.items), ...clients.destinations]} … />`} />
    </Section>
  </Page>;
}
