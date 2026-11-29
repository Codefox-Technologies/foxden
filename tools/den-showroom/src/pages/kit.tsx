import { useState } from "react";
import { Person } from "@brand/react/Avatar";
import { Button, Card, Chip, Field, IconButton, Input, Select, Textarea, type ChipTone } from "@brand/react/controls";
import { SearchInput } from "@brand/react/inputs";
import { useConfirm } from "@brand/react/Dialog";
import { EmptyState } from "@brand/react/feedback";
import { FilterMenu, Segmented } from "@brand/react/Filter";
import { Menu, MenuContent, MenuItem, MenuTrigger, Popover, PopoverContent, PopoverTrigger, Tooltip } from "@brand/react/Popover";
import { personHueMap } from "@brand/react/person-hues";
import { toast } from "@brand/react/Toaster";
import { Count, ToolbarBand } from "@brand/react/ToolbarBand";
import { Icon } from "../icons";
import { Page, Section, Specimen, States } from "../kit";
import { Table, THead, TBody, Tr, Th, Td, IdentCell } from "@brand/react/Table";
import type { PageProps } from "./index";
import { Preview } from "../examples";

const TONES: Array<[ChipTone, string]> = [
  ["quiet", "Draft"],
  ["neutral", "Archived"],
  ["info", "Live"],
  ["success", "Signed"],
  ["warning", "Open, needs a reply"],
  ["danger", "Declined"],
];

export function ChipsPage(_: PageProps) {
  return (
    <Page title="Chips and tags" lede="Status chips pair a word with an icon. These examples show each status on a white card and on a tinted panel.">
      <div className="sr-pair">
        <Specimen caption="On white">
          <div className="sr-row">
            {TONES.map(([tone, word]) => (
              <Chip key={tone} tone={tone} icon={<Icon name={tone === "success" ? "check" : tone === "danger" ? "alert" : "clock"} />}>
                {word}
              </Chip>
            ))}
          </div>
        </Specimen>
        <Specimen caption="On the panel (.fx-panel)">
          <div className="fx-panel sr-row" style={{ padding: 12, borderRadius: 8 }}>
            {TONES.map(([tone, word]) => (
              <Chip key={tone} tone={tone} icon={<Icon name={tone === "success" ? "check" : tone === "danger" ? "alert" : "clock"} />}>
                {word}
              </Chip>
            ))}
          </div>
        </Specimen>
      </div>
      <p className="fx-hint">Use Tag for a category: a square mark, a tag hue and visible words. The Marks and menus page documents both components.</p>
    </Page>
  );
}

const ROWS = [
  { name: "Customer experience survey Q3", owner: "Priya Raman", id: "p.raman@lumenworks.example", state: ["success", "Published"] as const, n: 132, closes: "30 Nov" },
  { name: "Event sign-up, October", owner: "Tobias Kerr", id: "t.kerr@northwind.example", state: ["quiet", "Not published"] as const, n: 0, closes: "18 Nov", selected: true },
  { name: "Vendor onboarding", owner: "Marcus Ellery", id: "m.ellery@northwind.example", state: ["danger", "Past its close date"] as const, n: 7, closes: "28 Oct", urgent: true },
  { name: "Quarterly NPS", owner: "Ines Moreau", id: "i.moreau@harborlytics.example", state: ["success", "Published"] as const, n: 58, closes: "12 Dec" },
];

export function TablePage(_: PageProps) {
  const [view, setView] = useState("all");
  const [values, setValues] = useState<Record<string, string>>({ owner: "" });
  const hues = personHueMap(ROWS.map((r) => ({ id: r.id })));
  return (
    <Page title="Toolbar and table" lede="Search, switch views and filter forms from the toolbar above the table. The toolbar and column headings share a tinted background.">
      <Table caption="Workspace forms" toolbar={
        <ToolbarBand label="Find forms">
          <SearchInput className="fx-toolbar-grow" placeholder="Search forms" aria-label="Search forms" />
          <Segmented
            label="View"
            size="sm"
            value={view}
            onValueChange={setView}
            options={[
              { value: "all", label: "All", hint: <Count>9</Count> },
              { value: "published", label: "Published", hint: <Count>6</Count> },
            ]}
          />
          <FilterMenu facets={[{ name: "owner", label: "Owner", options: ROWS.map((r) => ({ value: r.owner, label: r.owner })) }]} value={values} onValueChange={setValues} size="sm" />
          <span className="fx-toolbar-note">4 of 9 forms</span>
        </ToolbarBand>
        }>

          <THead>
            <Tr>
              <Th>Form</Th>
              <Th>Owner</Th>
              <Th>State</Th>
              <Th>Closes</Th>
              <Th numeric>Responses</Th>
            </Tr>
          </THead>
          <TBody>
            {ROWS.map((r) => (
              <Tr key={r.name} current={r.selected}>
                <Td>
                  <IdentCell title={r.name} />
                </Td>
                <Td>
                  <Person name={r.owner} hue={hues.get(r.id)} />
                </Td>
                <Td>
                  <Chip tone={r.state[0]}>{r.state[1]}</Chip>
                </Td>
                <Td>
                  {r.urgent ? (
                    <span className="fx-late">
                      <Icon name="alert" />
                      {r.closes}
                    </span>
                  ) : (
                    r.closes
                  )}
                </Td>
                <Td numeric>{r.n}</Td>
              </Tr>
            ))}
          </TBody>

      </Table>
      <p className="fx-hint">Rows: plain; the open row carries the marker, the selection wash and a 3px accent bar at its leading edge (current); an overdue row has no wash, its late cell is the ruby date with its icon (.fx-late) beside its chip.</p>
    </Page>
  );
}

export function KitPage(_: PageProps) {
  const confirm = useConfirm();
  const [seg, setSeg] = useState("week");
  return (
    <Page title="The rest of the kit" lede="Buttons, fields, menus and dialogs, with examples of hover, keyboard focus, press, disabled and invalid states.">
      <Section title="Buttons">
        <States
          rows={[
            { name: "Primary", render: (p) => <Button variant="primary" {...p}>Send for signature</Button> },
            { name: "Secondary", render: (p) => <Button {...p}>Export CSV</Button> },
            { name: "Ghost", render: (p) => <Button variant="ghost" {...p}>Archive</Button> },
            { name: "Danger", render: (p) => <Button variant="danger" {...p}>Delete form</Button> },
            { name: "Small", render: (p) => <Button size="sm" {...p}>Copy signing link</Button> },
            { name: "Icon", render: (p) => <IconButton aria-label="More actions" {...p}>⋯</IconButton> },
          ]}
        />
      </Section>
      <Section title="Fields" lede="controls.tsx's Input, Textarea and Field, as products use them today. They are deprecated: new code uses Field from Form.tsx with Input and Textarea from inputs.tsx (Forms).">
        <States
          columns={[
            { label: "Rest" },
            { label: "Hover", force: "hover" },
            { label: "Focus", force: "focus" },
            { label: "Disabled", props: { disabled: true } },
            { label: "Invalid", props: { "aria-invalid": true } },
          ]}
          rows={[
            { name: "Input", render: (p) => <Input placeholder="Search documents" aria-label="Search documents" {...p} /> },
            { name: "Textarea", render: (p) => <Textarea rows={2} placeholder="Add a note" aria-label="Note" {...p} /> },
            {
              name: "Select",
              render: (p) => (
                <Select aria-label="Stage" defaultValue="poc" {...p}>
                  <option value="qualified">Qualified</option>
                  <option value="poc">POC</option>
                  <option value="proposal">Proposal</option>
                </Select>
              ),
            },
          ]}
        />
        <div className="sr-grid">
          <Specimen caption="A field with its hint and error">
            <Field label="Work email" hint="We send the signing link here." error="This is not an email address.">
              <Input defaultValue="priya@" />
            </Field>
          </Specimen>
        </div>
      </Section>
      <Section title="Choosing">
        <div className="sr-grid">
          <Specimen caption="Segmented">
            <Segmented label="Period" value={seg} onValueChange={setSeg} options={[{ value: "week", label: "This week" }, { value: "month", label: "This month" }, { value: "quarter", label: "Quarter" }]} />
          </Specimen>
          <Specimen caption="Filter">
            <FilterMenu facets={[{ name: "stage", label: "Stage", options: ["Qualified", "Scoping", "POC", "Proposal", "Negotiation"].map((s) => ({ value: s, label: s })) }]} defaultValue={{ stage: "POC" }} />
          </Specimen>
        </div>
      </Section>
      <Section title="Floating and modal">
        <div className="sr-grid">
          <Specimen caption="Menu">
            <Menu>
              <MenuTrigger className="fx-btn">Form actions</MenuTrigger>
              <MenuContent aria-label="Actions for this form">
                <MenuItem onSelect={() => toast("Duplicated")}>Duplicate</MenuItem>
                <MenuItem onSelect={() => toast("Exported 132 responses", { tone: "success" })}>Export responses</MenuItem>
                <MenuItem tone="danger" onSelect={() => toast("Deleted")}>
                  Delete form
                </MenuItem>
              </MenuContent>
            </Menu>
          </Specimen>
          <Specimen caption="Popover and tooltip">
            <div className="sr-row">
              <Popover>
                <PopoverTrigger className="fx-btn">Details</PopoverTrigger>
                <PopoverContent style={{ padding: 14, width: "100%", maxWidth: 260 }} aria-label="Details">
                  Signed by 2 of 2, sealed 11:42. The certificate is attached.
                </PopoverContent>
              </Popover>
              <Tooltip content="Copy the signing link">
                <IconButton aria-label="Copy the signing link">
                  <svg width={16} height={16} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <rect x="9" y="9" width="12" height="12" rx="2" />
                    <path d="M5 15V5a2 2 0 0 1 2-2h10" />
                  </svg>
                </IconButton>
              </Tooltip>
            </div>
          </Specimen>
          <Specimen caption="Confirm: names what it discards; Cancel holds the focus">
            <Button
              variant="danger"
              onClick={() =>
                void confirm({
                  title: "Void Mutual NDA, Lumenworks?",
                  message: "Priya Raman's signature from 11:42 will be discarded, and Marcus Ellery's link will stop working. Both will be emailed. This can't be undone.",
                  confirmLabel: "Void document",
                })
              }
            >
              Void document
            </Button>
          </Specimen>
          <Specimen caption="Undo in a toast">
            <Button onClick={() => toast("Conversation resolved", { tone: "success", action: { label: "Undo", onClick: () => toast("Reopened") } })}>Resolve</Button>
          </Specimen>
        </div>
      </Section>
      <Section title="Surfaces">
        <div className="sr-grid">
          <Card title="Panel title" subtitle="Card subtitle, 13px">
            <p style={{ margin: "0 16px 16px" }}>A white card on the white page. No card inside a card.</p>
          </Card>
          <EmptyState title="No forms yet" hint="A form you create appears here, with its responses." action={<Button variant="primary">New form</Button>} />
        </div>
      </Section>
      <Section title="Card parts" lede="controls re-exports Card's parts, so a screen that takes Card from controls takes its header, body, footer, separator and subhead from the same import.">
        <div className="sr-grid">
          <Specimen caption="CardHeader, ruled"><Preview of="controls/CardHeader" /></Specimen>
          <Specimen caption="CardFooter with an action"><Preview of="controls/CardFooter" /></Specimen>
          <Specimen caption="CardSep between bodies"><Preview of="controls/CardSep" /></Specimen>
          <Specimen caption="SubHead"><Preview of="controls/SubHead" /></Specimen>
        </div>
      </Section>
      <Section title="SecretReveal" lede="A secret the server will never hand over again, such as an API key at creation: shown in full once, with a copy button and the warning to store it now.">
        <Specimen caption="At creation"><Preview of="copy/SecretReveal" /></Specimen>
      </Section>
    </Page>
  );
}
