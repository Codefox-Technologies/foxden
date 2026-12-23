import { useState, type ReactNode } from "react";
import { Dot, LogoTile, Tag, Threshold, Urgency, type TagHue } from "@brand/react/Marks";
import { Avatar, AvatarStack, Person, type AvatarSize } from "@brand/react/Avatar";
import { PERSON_HUES } from "@brand/react/person-hues";
import { Button, Card, Chip, type ChipTone } from "@brand/react/controls";
import { CardBody, CardHeader } from "@brand/react/Card";
import { Icon, type IconName } from "@brand/react/icons";
import { Menu, MenuButton, MenuContent, MenuItem, MenuLabel, MenuRadioGroup, MenuRadioItem, MenuSeparator, MenuSub, MenuSubContent, MenuSubTrigger } from "@brand/react/Popover";
import { Force, InUse, Page, Section, Specimen } from "../kit";
import { markUrl } from "../products";
import type { PageProps } from "./index";
import { Preview } from "../examples";
import { PlacesStates } from "./home-demos";
import { CodefoxByline, CodefoxWordmark, ProductLockup, ProductMark } from "@brand/react/Lockup";
import { SuiteHead } from "@brand/react/SuiteHead";
import { madeInApp } from "@brand/react/made-in-app";
import { AppAction, AppNote, AppRecord, AppsJoined, FromApp } from "@brand/react/OtherApp";
import { HeadToy } from "@brand/react/HeadToy";

const categories: Array<[TagHue, string]> = [["blue", "Customer support"], ["teal", "Internal"], ["purple", "External"], ["orange", "Returns"], ["pink", "Personal"], ["green", "Production"], ["yellow", "Research"], ["red", "Marketing"], ["grey", "Other"]];
const avatarSizes: AvatarSize[] = ["xs", "sm", "md", "lg", "xl"];
const groupings = ["Stage", "Owner", "Brand", "Channel"];
const longName = "Customer experience research across every Northwind workspace and external partner";
const tones: ChipTone[] = ["neutral", "quiet", "accent", "success", "warning", "danger", "info"];
const chipIcons: IconName[] = ["file-pen-line", "circle-dashed", "calendar-clock", "check-circle", "triangle-alert", "x-circle", "clock"];
const states = ["rest", "hover", "focus", "pressed"];
function Grid({ children }: { children: ReactNode }) { return <div className="sr-grid">{children}</div>; }
function Row({ children }: { children: ReactNode }) { return <div style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "center" }}>{children}</div>; }
function Narrow({ children }: { children: ReactNode }) { return <div style={{ width: "100%", maxWidth: 220 }}>{children}</div>; }
function MenuSurface({ children, label }: { children: ReactNode; label: string }) {
  return <Card><div className="fx-menu" role="menu" aria-label={label} style={{ width: "100%", maxWidth: 260 }}>{children}</div></Card>;
}
function SortMenu({ value, onValueChange }: { value: string; onValueChange: (value: string) => void }) {
  return <Menu><MenuButton label="Sort" value={value} /><MenuContent aria-label="Sort forms">
    <MenuLabel>Sort forms</MenuLabel><MenuRadioGroup value={value} onValueChange={onValueChange} aria-label="Order">
      {["Recently updated", "Name", "Most responses"].map(option => <MenuRadioItem key={option} value={option}>{option}</MenuRadioItem>)}
    </MenuRadioGroup>
    <MenuSeparator />
  </MenuContent></Menu>;
}

/** A deal's actions, with the stage it moves to and who it is shared with one level down. */
function DealMenu() {
  const [stage, setStage] = useState("Proposal");
  const [done, setDone] = useState("");
  return <Row><Menu><MenuButton label="Halcyon Health" value={stage} /><MenuContent aria-label="Deal actions">
    <MenuItem onSelect={() => setDone("Opened the deal.")}>Open deal</MenuItem>
    <MenuSub><MenuSubTrigger>Move to stage</MenuSubTrigger><MenuSubContent aria-label="Move to stage">
      <MenuRadioGroup aria-label="Stage" value={stage} onValueChange={value => { setStage(value); setDone(`Moved to ${value}.`); }}>
        {["Discovery", "Proposal", "Negotiation", "Won", "Lost"].map(value => <MenuRadioItem key={value} value={value}>{value}</MenuRadioItem>)}
      </MenuRadioGroup>
    </MenuSubContent></MenuSub>
    <MenuSub><MenuSubTrigger>Share</MenuSubTrigger><MenuSubContent aria-label="Share">
      <MenuItem onSelect={() => setDone("Link copied.")}>Copy link</MenuItem>
      <MenuItem onSelect={() => setDone("Sent to Northwind legal.")}>Email Northwind legal</MenuItem>
      <MenuSub><MenuSubTrigger>Send to a teammate</MenuSubTrigger><MenuSubContent aria-label="Send to a teammate">
        {["Priya Raman", "Marcus Ellery", "Dana Whitfield"].map(name => <MenuItem key={name} onSelect={() => setDone(`Sent to ${name}.`)}>{name}</MenuItem>)}
      </MenuSubContent></MenuSub>
    </MenuSubContent></MenuSub>
    <MenuSub><MenuSubTrigger disabled>Merge into</MenuSubTrigger></MenuSub>
    <MenuSeparator /><MenuItem tone="danger" onSelect={() => setDone("Archived.")}>Archive deal</MenuItem>
  </MenuContent></Menu><span role="status" className="fx-hint">{done}</span></Row>;
}

function MenuForm() {
  const [result, setResult] = useState("Forms are grouped by stage, drafts included.");
  return <form onSubmit={event => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    setResult(`Forms are grouped by ${String(data.get("group")).toLowerCase()}, ${data.has("drafts") ? "drafts included" : "published forms only"}.`);
  }} onReset={() => setResult("Back to grouping by stage, drafts included.")}>
    <Row><Menu><MenuButton label="Form settings" /><MenuContent aria-label="Form settings">
      <MenuRadioGroup name="group" defaultValue="Stage" aria-label="Group forms by">
        <MenuRadioItem value="Stage">Stage</MenuRadioItem><MenuRadioItem value="Owner">Owner</MenuRadioItem>
      </MenuRadioGroup><MenuSeparator />
    </MenuContent></Menu><Button type="reset">Reset</Button><Button type="submit">Save settings</Button></Row>
    <p role="status" className="fx-hint">{result}</p>
  </form>;
}

export function MarksKitPage({ product, v9 }: PageProps) {
  const [group, setGroup] = useState("Stage");
  const [sort, setSort] = useState("Recently updated");
  const head = <img src={markUrl(product.fox, "head", v9)} alt="" />;
  const forms = [
    { name: "Mobile app waitlist", hue: "teal" as const, status: "Draft", responses: 0 },
    { name: "Senior product designer application", hue: "purple" as const, status: "Published", responses: 30 },
    { name: "Customer experience survey Q3", hue: "pink" as const, status: "Published", responses: 132 },
  ].sort((a, b) => sort === "Name" ? a.name.localeCompare(b.name) : sort === "Most responses" ? b.responses - a.responses : 0);
  return <Page title="Marks and menus" lede="Categories, people and time signals, with menus that say what is selected. Each mark carries one meaning.">
    <InUse>
      <Section title="Forms and the next reply" lede="Northwind Outdoor's forms with their category tags and status chips, its calendar key, and a conversation still waiting for an owner. Sort changes the order of the forms.">
        <Specimen wide caption="Northwind Outdoor, 15 October 2026"><Card>
          <CardHeader title="Forms" subtitle="3 forms, 162 responses" actions={<SortMenu value={sort} onValueChange={setSort} />} ruled />
          <CardBody><div style={{ display: "grid", gap: 18 }}>
            {forms.map(form => <div key={form.name} style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
              <LogoTile name={form.name} kind="form" hue={form.hue} icon={<Icon name="file" />} />
              <div style={{ flex: "1 1 220px", minWidth: 0 }}><strong>{form.name}</strong><Row><Tag hue={form.hue} size="sm" variant="plain">{form.name.includes("survey") ? "Customer experience" : "Recruitment"}</Tag>{form.name.includes("designer") && <Chip tone="warning" size="sm">Test mode</Chip>}</Row></div>
              <Chip tone={form.status === "Published" ? "success" : "quiet"} size="sm" icon={<Icon name={form.status === "Published" ? "check-circle" : "file-pen-line"} />}>{form.status}</Chip><span>{form.responses} responses</span>
            </div>)}
          </div></CardBody>
        </Card></Specimen>
        <Grid><Specimen caption="Calendar key"><Row><Tag hue="purple" icon={<Icon name="users" />}>External 7</Tag><Tag hue="teal">Internal 9</Tag><Tag hue="pink" icon={<Icon name="user" />}>Personal 1</Tag></Row></Specimen>
          </Grid>
      </Section>
    </InUse>
    <Section title="Tag" lede="Names a category, such as a department or a kind of meeting, with a square mark beside its words. A tag never says how something is going; that is a Chip.">
      <Grid>{categories.map(([hue, label]) => <Specimen key={hue} caption={label}><Row><Tag hue={hue}>{label}</Tag><Tag hue={hue} variant="plain">{label}</Tag></Row></Specimen>)}
        {(["default", "sm"] as const).map(size => <Specimen key={size} caption={`Size: ${size}`}><Row><Tag hue="purple" size={size} icon={<Icon name="users" />}>External 7</Tag><Tag hue="teal" size={size}>Internal 9</Tag></Row></Specimen>)}
        <Specimen caption="Long text, narrow width"><Narrow><Tag hue="blue">{longName}</Tag></Narrow></Specimen>
        <Specimen caption="In a person's hue: what belongs to one person, with no category square"><Row>{PERSON_HUES.map(hue => <Tag key={hue} person={hue} size="sm" icon={<Icon name="signature" />}>Signature</Tag>)}</Row></Specimen>
      </Grid>
    </Section>
    <Section title="Dot" lede="A small mark for a category or a status, set beside its own words in the muted label style. Categories are squares and statuses are circles; a dot standing alone needs a name.">
      <Grid>{(["default", "sm"] as const).map(size => <Specimen key={size} caption={`Size: ${size}`}><Row>{categories.map(([hue, label]) => <Dot key={hue} hue={hue} size={size}>{label}</Dot>)}</Row></Specimen>)}
        <Specimen caption="Tones, with words"><Row><Dot tone="neutral">Not started</Dot><Dot tone="attention">Needs a reply</Dot><Dot tone="urgent">Past reply line</Dot><Dot tone="success">Complete</Dot><Dot tone="info">Scheduled</Dot></Row></Specimen>
        <Specimen caption="Hollow: what did not happen"><Row><Dot tone="attention" hollow>Missed</Dot><Dot tone="neutral" hollow>We called, no answer</Dot><Dot tone="neutral">Answered</Dot></Row></Specimen>
        <Specimen caption="Explicit shape and standalone name"><Row><Dot hue="teal" square={false} aria-label="Internal meetings" /><Dot tone="neutral" square aria-label="Version 1" /></Row></Specimen>
      </Grid>
    </Section>
    <Section title="Urgency" lede="Flags something due soon or already late, with an icon and words. It appears only once a value reaches its threshold, so a calm record stays calm.">
      <Grid><Specimen caption="Below the threshold, no mark"><span>Closes in 14 days</span><Urgency tone="attention" value={0} threshold={1}>Needs a reply</Urgency></Specimen>
        <Specimen caption="Attention"><Urgency tone="attention">Closes tomorrow</Urgency></Specimen>
        <Specimen caption="Urgent"><Urgency tone="urgent">4d past close</Urgency></Specimen>
        <Specimen caption="Custom icon"><Urgency tone="urgent" icon={<Icon name="calendar" />}>Reply was due at 14:57</Urgency></Specimen>
        <Specimen caption="Long text, narrow width"><Narrow><Urgency tone="attention">Three conversations are unassigned and need a reply before the visitor leaves</Urgency></Narrow></Specimen>
      </Grid>
    </Section>
    <Section title="Threshold" lede="Labels the line a value is measured against, such as a one-hour reply target. Keep it beside the value it governs."><Grid>
      <Specimen caption="Reply clock"><Threshold>1h reply line</Threshold></Specimen><Specimen caption="Narrow and long"><Narrow><Threshold>4h from the visitor's last message</Threshold></Narrow></Specimen>
    </Grid></Section>
    <Section title="LogoTile" lede="A square tile that identifies a company or a form at a glance. Companies take a person hue and forms a category hue; store the hue if a rename must keep it.">
      <Grid>{(["sm", "md", "lg"] as const).map(size => <Specimen key={size} caption={`Size: ${size}`}><Row><LogoTile name="Verde Mobility" size={size} /><LogoTile name="Client intake" kind="form" hue="red" size={size} icon={<Icon name="file" />} /></Row></Specimen>)}
        <Specimen caption="Company hues"><Row>{PERSON_HUES.map(hue => <LogoTile key={hue} name="Northwind Outdoor" hue={hue} aria-label={`Northwind Outdoor, ${hue}`} />)}</Row></Specimen>
        <Specimen caption="Form hues"><Row>{categories.map(([hue, label]) => <LogoTile key={hue} kind="form" hue={hue} name={label} icon={<Icon name="file" />} aria-label={label} />)}</Row></Specimen>
        <Specimen caption="Unknown company"><LogoTile name="" aria-label="Unknown company" /></Specimen>
        <Specimen caption="Long name, narrow width"><Narrow><Row><LogoTile name={longName} /><span>{longName}</span></Row></Narrow></Specimen>
      </Grid>
    </Section>
    <Section title="ProductMark" lede="The product's own square mark, drawn from the suite's generated art (react/product-art.data.ts): the species head for a den product, the machine glyph for Pulse and Foxden Admin. No product keeps a copy of a master under its public/.">
      <Grid>
        <Specimen caption="Den species"><Row>{(["fennec", "corsac", "pampas", "recall", "cape", "library"] as const).map(id => <ProductMark key={id} app={id} size={24} />)}</Row></Specimen>
        <Specimen caption="Machine"><Row><ProductMark app="pulse" size={24} /><ProductMark app="management" size={24} /></Row></Specimen>
        <Specimen caption="Named, standing alone"><ProductMark app="fennec" size={32} alt="Fennec CRM" /></Specimen>
      </Grid>
    </Section>
    <Section title="SuiteHead" lede="An app's logo: the app switcher's own art (react/suite-heads.data.ts), wherever one app shows another. Bare, or on a small paper tile for a column of apps. A screen that shows its own app draws ProductMark.">
      <Grid>
        <Specimen caption="The suite"><Row>{(["recall", "corsac", "fennec", "pampas", "communications", "cape", "library"] as const).map(id => <SuiteHead key={id} app={id} width={48} height={48} />)}</Row></Specimen>
        <Specimen caption="On a tile"><Row>{(["recall", "corsac", "fennec", "management"] as const).map(id => <SuiteHead key={id} app={id} tile size={24} />)}</Row></Specimen>
        <Specimen caption="Large, named"><SuiteHead app="recall" alt="Arctic" width={120} height={120} /></Specimen>
      </Grid>
    </Section>
    <Section title="Another app" lede="What one app shows of another, the same everywhere (react/OtherApp.tsx). The other app's logo is the signal: no colour or surface of its own. An app that is not connected is not drawn.">
      <Grid>
        <Specimen caption="AppRecord: a record that lives there"><div style={{ display: "grid", gap: 16, width: "100%" }}>
          <AppRecord app="fennec" name="Northwind renewal" detail="At Proposal, with Priya Raman" href="#fennec" target="_self" />
          <AppRecord app="communications" name="The export stops at 500 rows" detail="Last activity 2 hours ago" state={<Chip tone="accent">Open</Chip>} href="#support" target="_self" />
          <AppRecord app="library" name="Security questionnaire" detail="You cannot open this one" />
        </div></Specimen>
        <Specimen caption="Small, on one line"><div style={{ display: "grid", gap: 8, width: "100%" }}>
          <AppRecord app="fennec" size="sm" name="Harbor Logistics" detail="Lead, New" href="#fennec" target="_self" />
          <AppRecord app="recall" size="sm" place={false} name="Kick-off call" detail="21 Dec 2026" href="#meet" target="_self" />
        </div></Specimen>
        <Specimen caption="Long words, narrow"><Narrow><AppRecord app="fennec" name={longName} detail="At Negotiation, with Priya Raman, closing 21 Dec 2026" state={<Chip>Open</Chip>} href="#fennec" target="_self" /></Narrow></Specimen>
        <Specimen caption="AppAction: a press that goes there"><Row><AppAction app="fennec" variant="primary">Add as a lead</AppAction><AppAction app="fennec" size="sm">Add as a lead</AppAction><AppAction app="cape" size="xs" variant="ghost">Call</AppAction><AppAction app="fennec" loading loadingLabel="Adding…">Add as a lead</AppAction><AppAction app="library" size="sm" href="#library" target="_self">Open the client space</AppAction></Row></Specimen>
        <Specimen caption="madeInApp: the answer to a press that made something there"><Row><Button size="sm" onClick={() => madeInApp({ app: "fennec", says: "Lead added", name: "Harbor Logistics", href: "#fennec", target: "_self" })}>Lead added</Button><Button size="sm" onClick={() => madeInApp({ app: "corsac", says: "Sent for signature", name: "Mutual NDA" })}>Sent for signature</Button></Row></Specimen>
        <Specimen caption="FromApp: where it came from"><Row><FromApp app="cape">From a call</FromApp><FromApp app="recall" href="#meet" target="_self">Agreed in Kick-off call</FromApp><FromApp app="pampas" /></Row></Specimen>
        <Specimen caption="AppsJoined: connected, and not"><Row><AppsJoined apps={["cape", "fennec"]} /><AppsJoined apps={["pampas", "library"]} joined={false} /></Row></Specimen>
        <Specimen caption="AppNote: when it cannot say"><div style={{ display: "grid", gap: 12 }}><AppNote app="communications" state="asking" /><AppNote app="communications" state="silent" action={<Button size="xs">Try again</Button>} /><AppNote app="recall" state="denied" /></div></Specimen>
      </Grid>
    </Section>
    <Section title="HeadToy" lede="An app's head as a toy, for a page that wants the apps to feel alive (the playground's front door). It leans toward the pointer while on screen, hops when poked by a click, a tap, Enter or Space, turns a full circle every fifth poke, and says one of its lines in a bubble a screen reader hears too. Nothing moves under reduced motion; the bubble still answers.">
      <Grid>
        <Specimen caption="Poke it"><HeadToy app="recall" label="Poke Arctic" size={96} lines={["I took notes on that.", "Who broke staging? Not me."]} /></Specimen>
        <Specimen caption="A row of them, leaning less"><Row>{(["corsac", "fennec", "pampas"] as const).map(id => <HeadToy key={id} app={id} label={`Poke ${id}`} size={56} lean={5} />)}</Row></Specimen>
      </Grid>
    </Section>
    <Section title="ProductLockup" lede="The product's word-pair lockup, such as FENNEC · CRM: the shipped asset, never re-set in a UI face. Unpinned, both masters are drawn and css/shell.css picks by the product's theme; ground pins one master for a canvas that does not follow the theme.">
      <Grid>
        <Specimen caption="Pinned to paper"><Row>{(["fennec", "corsac", "pampas", "recall", "cape", "library", "pulse", "management"] as const).map(id => <ProductLockup key={id} app={id} height={20} ground="light" />)}</Row></Specimen>
        <Specimen caption="Pinned to the rail's ground"><div className="fx-rail" style={{ display: "inline-flex", gap: 20, padding: "14px 20px", borderRadius: 10, alignItems: "center", flexWrap: "wrap" }}>{(["fennec", "corsac", "pampas", "recall", "cape", "library", "pulse", "management"] as const).map(id => <ProductLockup key={id} app={id} height={20} ground="dark" />)}</div></Specimen>
      </Grid>
    </Section>
    <Section title="The rail head: lockup and byline" lede="The expanded rail's head: the lockup with the den byline beneath it. The rail is the byline's one surface and it is always the species' deep ground, so the byline draws its dark master there. Machine products carry no byline.">
      <Specimen caption="The rail head, as every den product draws it"><Preview of="Lockup/ProductLockup" /></Specimen>
    </Section>
    <Section title="CodefoxByline" lede="The den attribution device, by Codefox, as shipped on both grounds. Unpinned it follows the theme, like an unpinned lockup.">
      <Grid>
        <Specimen caption="On paper"><CodefoxByline ground="light" /></Specimen>
        <Specimen caption="On the rail's ground"><div className="fx-rail" style={{ display: "inline-flex", padding: "12px 18px", borderRadius: 10, alignItems: "center" }}><CodefoxByline ground="dark" /></div></Specimen>
      </Grid>
    </Section>
    <Section title="CodefoxWordmark" lede="The CODEFOX anchor wordmark (fox aside): exactly once per property, in place of a byline. Machine products are the usual bearer.">
      <Grid>
        <Specimen caption="On paper"><CodefoxWordmark /></Specimen>
      </Grid>
    </Section>
    <Section title="Person" lede="A person as a face and a name, wherever someone is named in a list, a header or a filter. Nobody assigned reads Unassigned, and the viewer can be marked as You.">
      <Grid>{avatarSizes.map(size => <Specimen key={size} caption={`Size: ${size}`}><Row><Person name="Maya Okafor" hue="jade" size={size} you /><Person empty size={size} /></Row></Specimen>)}
        <Specimen caption="You only"><Person name="Maya Okafor" hue="jade" you youOnly /></Specimen>
        <Specimen caption="Agent"><Person name="Support agent" mark={head} detail="Northwind Outdoor" /></Specimen>
        <Specimen caption="Heading a card: variant title"><Card><CardBody><Person name="Tom Brennan" hue="azure" size="lg" variant="title" detail="Member · active 5h ago, holding three conversations" /></CardBody></Card></Specimen>
        <Specimen caption="Long name, narrow width"><Narrow><Person name="Alexandra Whitfield-Montgomery" size="md" detail="Northwind Outdoor, customer experience" you /></Narrow></Specimen>
      </Grid>
    </Section>
    <Section title="Avatar" lede="A person's face on its own: in a stack, a table cell or beside a signature. It can carry a signer's status or a meeting response as a corner badge, always with words for screen readers.">
      <Grid>{avatarSizes.map(size => <Specimen key={size} caption={`Size: ${size}`}><Row><Avatar name="Support agent" label="Support agent" mark={head} size={size} /><Avatar name="Priya Raman" hue="bronze" size={size} label="Priya Raman" /></Row></Specimen>)}
        {(["signed", "viewed", "declined", "waiting"] as const).map((status, index) => <Specimen key={status} caption={`Signature: ${status}`}><Row>{avatarSizes.map(size => <Avatar key={size} name={["Marcus Ellery", "Samuel Reed", "Priya Raman", "Tobias King"][index]!} status={status} size={size} />)}</Row></Specimen>)}
        <Specimen caption="A document's signers"><div style={{ display: "grid", gap: 16 }}><strong>Mutual NDA, Lumenworks</strong><AvatarStack people={[{ name: "Priya Raman", status: "signed" }, { name: "Marcus Ellery", status: "viewed" }, { name: "Tobias King", status: "waiting" }]} /><Person name="Priya Raman" status="signed" detail="Signed at 11:42" /><Person name="Marcus Ellery" status="viewed" detail="Opened the agreement at 11:43" /></div></Specimen>
        <Specimen caption="Long signer name in a narrow row"><Narrow><Person name="Alexandra Montgomery-Williams" status="declined" detail="Asked for a revised liability clause" /></Narrow></Specimen>
        <Specimen caption="A status survives the photo fallback"><Avatar name="Dana Whitfield" image="/missing-signer-photo.png" status="waiting" size="lg" label="Dana Whitfield" /></Specimen>
        <Specimen caption="A named signature face can receive focus"><Force state="focus"><Avatar name="Ines Mercer" label="Ines Mercer" status="signed" tabIndex={0} /></Force></Specimen>
        <Specimen caption="Image unavailable, initials remain"><Avatar name="Priya Raman" image="/missing-attendee-photo.png" hue="bronze" size="md" label="Priya Raman" /></Specimen>
        {(["accepted", "tentative", "declined", "needsAction"] as const).map(responseStatus => <Specimen key={responseStatus} caption={responseStatus}><Row>{(["member", "invited", "external"] as const).map(tier => <Avatar key={tier} name="Priya Raman" hue="bronze" label="Priya Raman" responseStatus={responseStatus} tier={tier} size="md" />)}</Row></Specimen>)}
      </Grid>
    </Section>
    <Section title="People and places" lede="Who has come so far as faces, with each place still free left open up to the goal. Without a goal, only the people. Past forty places the count stands alone.">
      <PlacesStates />
    </Section>
    <Section title="Chip" lede="Names the state of a record, such as Published, Declined or In progress, with a tone and an icon. A category is a Tag, never a chip."><Grid>
      {(["default", "sm"] as const).map(size => <Specimen key={size} caption={`Size: ${size}`}><Row>{tones.map((tone, index) => <Chip key={tone} tone={tone} size={size} icon={<Icon name={chipIcons[index]!} />}>{["Draft", "Not started", "Scheduled", "Published", "Needs review", "Declined", "In progress"][index]}</Chip>)}</Row></Specimen>)}
    </Grid></Section>
    <Section title="MenuButton" lede="Opens a menu and shows the current choice beside its label, such as Group by Stage. Use it for sorting, grouping and display options above a list."><Grid>
      {states.map(state => <Specimen key={state} caption={state}><Menu><Force state={state === "rest" ? undefined : state}><MenuButton label="Group by" value="Stage" /></Force><MenuContent aria-label="Group opportunities"><MenuItem>Stage</MenuItem></MenuContent></Menu></Specimen>)}
      {(["touch", "default", "sm", "xs"] as const).map(size => <Specimen key={size} caption={`Size: ${size}`}><Menu><MenuButton label="Group by" value="Stage" size={size} /><MenuContent aria-label="Group opportunities"><MenuItem>Stage</MenuItem></MenuContent></Menu></Specimen>)}
      <Specimen caption="Disabled"><Menu><MenuButton label="Group by" value="Stage" disabled /></Menu></Specimen>
      <Specimen caption="Value not set"><Menu><MenuButton label="Options" /><MenuContent aria-label="Options"><MenuItem>Export CSV</MenuItem></MenuContent></Menu></Specimen>
      <Specimen caption="Long value, narrow width"><Narrow><Menu><MenuButton label="Group by" value={longName} title={longName} /></Menu></Narrow></Specimen>
    </Grid></Section>
    <Section title="MenuRadioGroup and MenuRadioItem" lede="Choices in a menu where exactly one applies, such as the sort order. The arrow keys and typing move between items; choosing one closes the menu.">
      <Grid><Specimen caption="Controlled, live"><Menu><MenuButton label="Group by" value={group} /><MenuContent aria-label="Group opportunities"><MenuRadioGroup aria-label="Group by" value={group} onValueChange={setGroup}>{groupings.map(value => <MenuRadioItem key={value} value={value}>{value}</MenuRadioItem>)}</MenuRadioGroup></MenuContent></Menu></Specimen>
        <Specimen caption="Uncontrolled, retained on reopening"><Menu><MenuButton label="Group by" /><MenuContent aria-label="Group opportunities"><MenuRadioGroup aria-label="Group by" defaultValue="Stage">{groupings.map(value => <MenuRadioItem key={value} value={value}>{value}</MenuRadioItem>)}</MenuRadioGroup></MenuContent></Menu></Specimen>
        {states.map(state => <Specimen key={state} caption={`Selected, ${state}`}><Menu><MenuSurface label="Group by"><MenuRadioGroup defaultValue="Stage" aria-label="Group by"><Force state={state === "rest" ? undefined : state}><MenuRadioItem value="Stage">Stage</MenuRadioItem></Force><MenuRadioItem value="Owner">Owner</MenuRadioItem><MenuRadioItem value="Brand" disabled>Brand, unavailable</MenuRadioItem></MenuRadioGroup></MenuSurface></Menu></Specimen>)}
        <Specimen caption="Long label, narrow width"><Narrow><Menu><MenuSurface label="Group by"><MenuRadioGroup defaultValue="workspace" aria-label="Group by"><MenuRadioItem value="workspace">{longName}</MenuRadioItem></MenuRadioGroup></MenuSurface></Menu></Narrow></Specimen>
      </Grid>
    </Section>
    <Section title="MenuSub, MenuSubTrigger and MenuSubContent" lede="A menu inside a menu, for a choice that needs its own list, such as the stage to move a deal to. ArrowRight, Enter or Space opens it on its first item; ArrowLeft or Escape goes back to its row. The pointer opens it after a short rest and can cross to it on a diagonal."><Grid>
      <Specimen caption="Live, with a nested submenu"><DealMenu /></Specimen>
      {[...states, "open"].map(state => <Specimen key={state} caption={state === "open" ? "Row, submenu open" : `Row, ${state}`}><Menu><MenuSurface label="Deal actions"><MenuItem>Open deal</MenuItem><MenuSub open={state === "open"}><Force state={state === "rest" || state === "open" ? undefined : state}><MenuSubTrigger>Move to stage</MenuSubTrigger></Force></MenuSub><MenuSub><MenuSubTrigger disabled>Merge into</MenuSubTrigger></MenuSub></MenuSurface></Menu></Specimen>)}
    </Grid></Section>
    <Section title="Menus in a form" lede="Menu choices can belong to a form: they post with it even while the menu is closed, and Reset puts them back."><Specimen wide caption="Native FormData and reset"><MenuForm /></Specimen></Section>
    <Section title="MenuSeparator" lede="A soft rule inside the menu padding. Separate a destructive command from the other choices."><Specimen caption="Actions"><Menu><MenuSurface label="Form actions"><MenuItem>Duplicate form</MenuItem><MenuSeparator /><MenuItem tone="danger">Archive form</MenuItem></MenuSurface></Menu></Specimen></Section>
    <Section title="MenuLabel" lede="A heading inside a menu that names the choices below it. Point the group at it so screen readers hear the same name."><Specimen caption="Named section"><Menu><MenuSurface label="Form options"><MenuLabel id="marks-display-label">Display</MenuLabel><MenuRadioGroup defaultValue="all" aria-labelledby="marks-display-label"><MenuRadioItem value="all">All forms</MenuRadioItem><MenuRadioItem value="published">Published forms</MenuRadioItem></MenuRadioGroup></MenuSurface></Menu></Specimen></Section>
    <Section title="MenuTrigger" lede="Makes any button a menu's trigger, opening on a click or an arrow key. MenuButton is the ready-made trigger that also shows the current choice.">
      <Specimen caption="A button as the trigger"><Preview of="Popover/MenuTrigger" /></Specimen>
    </Section>
  </Page>;
}
