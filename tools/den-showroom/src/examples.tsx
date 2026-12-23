import { Help } from "@brand/react/Help";
import { AutoRefresh } from "@brand/react/AutoRefresh";
import { RouteProgress } from "@brand/react/RouteProgress";
import { Dialog, DialogTrigger, DialogContent, DialogTitle, DialogDescription, DialogFooter, DialogClose, Drawer, DrawerHeader, ConfirmDialog, ConfirmProvider, useConfirm } from "@brand/react/Dialog";
import { CopyButton, CopyField } from "@brand/react/copy";
import { useRef, useState, type ReactNode } from "react";
import { ThemeMenu } from "@brand/react/ThemeMenu";
import { Field } from "@brand/react/Form";
import { Input, NumberInput, PasswordInput, SearchInput, Textarea } from "@brand/react/inputs";
import { Checkbox, CheckboxGroup, Radio, RadioCards, RadioGroup, Switch } from "@brand/react/Choice";
import { Fieldset, FormActions, FormSection, FormGrid } from "@brand/react/FormLayout";
import { Kbd } from "@brand/react/Kbd";
import { Link } from "@brand/react/Link";
import { Spinner, VisuallyHidden } from "@brand/react/Spinner";
import { Breadcrumbs, CopyRow, Facts, HeadBand, KeyFacts, ScopeLine, SectionHead, SettingsGroup, SettingsRow, SuiteManagedRow, SyncState, TopBar } from "@brand/react/Frame";
import { SyncIcon } from "@brand/react/SyncIcon";
import { EmptyState, PageHeader, StatTile } from "@brand/react/feedback";
import { Dot, Face, LogoTile, Tag, Threshold, Urgency } from "@brand/react/Marks";
import { BackgroundStatus } from "@brand/react/BackgroundWork";
import { Avatar, AvatarStack, Person } from "@brand/react/Avatar";
import { Button, Card, Chip, IconButton, Select, Label, FieldError, buttonClass } from "@brand/react/controls";
import { goToLetters, isMac } from "@brand/react/keys";
import { everywhere } from "@brand/react/shortcuts";
import { Popover, PopoverTrigger, PopoverContent, Tooltip, Menu, MenuButton, MenuContent, MenuItem, MenuLabel, MenuRadioGroup, MenuRadioItem, MenuSeparator, MenuSub, MenuSubContent, MenuSubTrigger } from "@brand/react/Popover";
import { PlaygroundNote } from "@brand/react/PlaygroundNote";
import { Alert, Banner, Count, Insight, Meter, NavProgress, NoAccess, NotFound, Progress, ProgressRing, ReadOnlyNote, RouteError } from "@brand/react/Notice";
import { TabPanel, Tabs } from "@brand/react/Tabs";
import { Accordion, Pagination, Steps } from "@brand/react/Navigation";
import { TableEmpty, TableSkeleton, IdentCell, TBody, THead, Table, Td, Th, Tr } from "@brand/react/Table";
import { useBulkSelect, BulkBar, PickAll, PickBox } from "@brand/react/Selection";
import { Toaster } from "@brand/react/Toaster";
import { Figure, Tiles, FiguresBand } from "@brand/react/Figures";
import { List, ListGroup, ListItem } from "@brand/react/List";
import { CardBody, CardFooter, CardHeader, CardSep, SubHead } from "@brand/react/Card";
import { SortableList } from "@brand/react/SortableList";
import { HoverCard } from "@brand/react/HoverCard";
import { LocalTime } from "@brand/react/LocalTime";
import { Combobox } from "@brand/react/Combobox";
import { Picker } from "@brand/react/Picker";
import { MultiSelect, TagInput } from "@brand/react/TagInput";
import { MentionsTextarea } from "@brand/react/Mentions";
import { ToggleButton, ToggleGroup } from "@brand/react/Toggle";
import { Slider } from "@brand/react/Slider";
import { ColourPicker } from "@brand/react/ColourPicker";
import { PersonHueSurface } from "@brand/react/PersonHueSurface";
import { FilterMenu, Segmented } from "@brand/react/Filter";
import { GoogleMark, Icon, MicrosoftMark } from "@brand/react/icons";
import { ServiceMark } from "@brand/react/ServiceMark";
import { MachineLine } from "@brand/react/MachineLine";
import { NowRule, WaitGauge, TimeAxis, NowTag, NowLine } from "@brand/react/Now";
import { FluidBarList, FluidChartSkeleton, FluidColumns, FluidDelta, FluidGauge, FluidSpark, FluidStackBar, FluidStageBars, FluidTrend } from "@brand/react/FluidCharts";
import { SegmentedLinks } from "@brand/react/SegmentedLinks";
import { BarChart, DivergingBars, Funnel, HBars, HeatGrid, Legend, LineChart, PartsBar, Sparkline } from "@brand/react/Charts";
import { ChartFrame } from "@brand/react/ChartFrame";
import { ChartTip } from "@brand/react/ChartTip";
import { Timeline, TimelineEvent } from "@brand/react/Timeline";
import { ReaderTimeline } from "@brand/react/ReaderTimeline";
import { Transcript, TranscriptNote, Utterance } from "@brand/react/Transcript";
import { SpanLanes } from "@brand/react/SpanLanes";
import { FileDrop, FileList, ImageUpload } from "@brand/react/FileDrop";
import { Attachment } from "@brand/react/Attachment";
import { CodeBlock, CodeText } from "@brand/react/CodeBlock";
import { Waveform } from "@brand/react/AudioPlayer";
import { ListEditor } from "@brand/react/ListEditor";
import { Calendar } from "@brand/react/Calendar";
import { LocaleProvider } from "@brand/react/locale";
import { DateInput, DatePicker, DateRangePicker, DateTimeField, TimeInput } from "@brand/react/DateField";
import { ListPane } from "@brand/react/SplitPane";
import { SettingsLayout, SettingsMenu, SettingsSection, DetailLayout, Workspace } from "@brand/react/Layouts";
import { settingsMenu } from "@brand/react/settings-menu";
import { PaletteItem, PaletteTiles, OptionList, SignerTile } from "@brand/react/Builder";
import { NextOutCard } from "@brand/react/NextOut";
import { LinkSentence } from "@brand/react/LinkSentence";
import { FirstThing } from "@brand/react/FirstThing";
import { JobTimeline } from "@brand/react/JobTimeline";
import { PeoplePlaces } from "@brand/react/PeoplePlaces";
import { ReviewPanel, ReviewQueue } from "@brand/react/ReviewQueue";
import { StoryCard } from "@brand/react/StoryCard";
import { AgainstUsual } from "@brand/react/AgainstUsual";
import { WeekCard, WeekGrid } from "@brand/react/WeekGrid";
import { LiveFeed } from "@brand/react/LiveFeed";
import { BlockCanvas, BlockOutline } from "@brand/react/BlockCanvas";
import { BrowserWindow, PreviewFrame } from "@brand/react/PreviewFrame";
import { ImageGrid } from "@brand/react/ImageGrid";
import { CropFrame } from "@brand/react/CropFrame";
import { LinkPreview } from "@brand/react/LinkPreview";
import { BulkSelectionProvider } from "@brand/react/Selection";
import { ToolbarBand } from "@brand/react/ToolbarBand";
import { ActivityLog } from "@brand/react/ActivityLog";
import { ApiKeysPanel } from "@brand/react/ApiKeysPanel";
import { ApiKeyForm, SecretForm } from "@brand/react/ApiKeyForm";
import { WebhooksPanel } from "@brand/react/WebhooksPanel";
import { WebhookForm } from "@brand/react/WebhookForm";
import { WebhookActions } from "@brand/react/WebhookActions";
import { ViewFrame, ViewPane, ViewSwitch } from "@brand/react/ViewSwitch";
import { ActivityTimeline } from "@brand/react/ActivityTimeline";
import { RowActions } from "@brand/react/RowActions";
import { HeadActions } from "@brand/react/HeadActions";
import { SkeletonRows } from "@brand/react/Skeleton";

import { ButtonGroup, SplitButton } from "@brand/react/ButtonGroup";
import { InlineEdit } from "@brand/react/InlineEdit";
import { PinInput } from "@brand/react/PinInput";
import { ViewSwitcher } from "@brand/react/ViewSwitcher";
import { Thread, MessageGroup, Message, ThreadDivider, ThreadEvent } from "@brand/react/Conversation";
import { Composer } from "@brand/react/Composer";
import { Board, BoardCard, BoardColumn } from "@brand/react/Board";
import { MonthView } from "@brand/react/CalendarViews";
import { FactsStrip } from "@brand/react/FactsStrip";
import { Prose } from "@brand/react/Reading";
import { PdfPages } from "@brand/react/PdfPages";
import { ActionForm, SubmitButton } from "@brand/react/ActionForm";
import { AppSwitcher, LetterMark } from "@brand/react/AppSwitcher";
import { Dock } from "@brand/react/Dock";
import { BugReportButton, BugReportDialog } from "@brand/react/BugReportDialog";
import { HeatSurface } from "@brand/react/ChartFrame";
import { ChoosingList } from "@brand/react/Combobox";
import { AssistantTrigger, CommandPalette, PaletteTrigger, ShortcutSheet, SuiteKeys } from "@brand/react/CommandPalette";
import { ThreadViewport } from "@brand/react/Composer";
import { FilterPicker } from "@brand/react/Filter";
import { Fieldset as FormFieldset, FormActions as FormActionRow, FormSection as FormSectionBlock, FormGrid as FormGridLayout } from "@brand/react/Form";
import { Fox, WaitingFox } from "@brand/react/Fox";
import { FoxRun } from "@brand/react/FoxRun";
import { Breadcrumbs as CrumbTrail } from "@brand/react/FrameBreadcrumbs";
import { UpdateBanner, UpdateMark, UpdatesPanel } from "@brand/react/Updates";
import { Highlight } from "@brand/react/Highlight";
import { MachineIcon } from "@brand/react/MachineLine";
import { BellIcon, NotificationBadge, NotificationBell, NotificationPanel, NotificationSettingsDialog } from "@brand/react/Notifications";
import { AxisView } from "@brand/react/Now";
import { PaneHandle } from "@brand/react/PaneHandle";
import { PhoneSign } from "@brand/react/PhoneSign";
import { MenuTrigger } from "@brand/react/Popover";
import { Rail } from "@brand/react/Rail";
import { TodayPanel } from "@brand/react/TodayPanel";
import { ProductRail as SuiteProductRail } from "@brand/react/ProductRail";
import { SearchSelect } from "@brand/react/SearchSelect";
import { OpenRow, TableScroller } from "@brand/react/Selection";
import { SignInScreen } from "@brand/react/SignInScreen";
import { ScreenCheck, ScreenField, ScreenSubmit } from "@brand/react/ScreenField";
import { Loading, Skeleton, SkeletonBoard, SkeletonCard, SkeletonFilterBar, SkeletonHeader, SkeletonTable, SkeletonText, SkeletonTiles } from "@brand/react/Skeleton";
import { AccordionBehaviour } from "@brand/react/Tabs";
import { SettledTimeAxis } from "@brand/react/TimeAxisSettled";
import { Count as BandCount } from "@brand/react/ToolbarBand";
import { CardBody as ControlsCardBody, CardFooter as ControlsCardFooter, CardHeader as ControlsCardHeader, CardSep as ControlsCardSep, Field as ControlsField, Input as ControlsInput, SubHead as ControlsSubHead, Textarea as ControlsTextarea } from "@brand/react/controls";
import { SecretReveal } from "@brand/react/copy";
import { SubmitChordHint } from "@brand/react/submit-chord";
import { EditorToolbar } from "@brand/react/Editor";
import { VersionDiff } from "@brand/react/VersionDiff";
import { Keypad } from "@brand/react/Keypad";
import { LevelMeter } from "@brand/react/LevelMeter";
import { CodefoxByline, CodefoxWordmark, ProductLockup, ProductMark } from "@brand/react/Lockup";
import { SuiteHead } from "@brand/react/SuiteHead";
import { madeInApp } from "@brand/react/made-in-app";
import { AppAction, AppNote, AppRecord, AppsJoined, FromApp } from "@brand/react/OtherApp";
import { HeadToy } from "@brand/react/HeadToy";
// Release 2 areas' components, each between its own two lines, here and at the end of EXAMPLES.
// journeys: start
import { FlowCap, FlowPath } from "@brand/react/FlowPath";
// journeys: end
// social: start
// social: end
// feedback: start
import { ScoreScale } from "@brand/react/ScoreScale";
// feedback: end
// The next round's areas, the same way.
// listening: start
// listening: end
// studio: start
import { Proposal } from "@brand/react/Proposal";
// studio: end
// blog: start
import { SearchPreview } from "@brand/react/SearchPreview";
// blog: end
// paid: start
// paid: end
// Round A: the small wins' QrCode.
// small-wins: start
import { QrCode } from "@brand/react/QrCode";

/** A real code's grid, as a product's encoder returns it (https://l.example.com/open-day?qr=1, level M): the library only draws. */
function openDayModules(): boolean[][] {
  return [
    "11111110110010011111101111111",
    "10000010101010110010001000001",
    "10111010010001110010101011101",
    "10111010101010000101001011101",
    "10111010011001000111101011101",
    "10000010011010100001101000001",
    "11111110101010101010101111111",
    "00000000100111100100000000000",
    "10110111010001100110001001011",
    "01111101111100000011111110001",
    "10001111101010101110000100110",
    "01000000101001100010111010001",
    "00001111001100001101000101100",
    "01010101011001010001001000111",
    "00111110110000101111110100111",
    "10110100110011000011000110010",
    "11000110011100001000110111010",
    "01101001101101010100110101110",
    "10111110001010011000010000100",
    "00010101100100000111000010100",
    "01101011100001000110111111100",
    "00000000111001101010100011111",
    "11111110111111001111101011010",
    "10000010111000010001100011010",
    "10111010000000101100111110110",
    "10111010110101110101110111001",
    "10111010101001000000000000101",
    "10000010001111110000101011010",
    "11111110101011011011100010010",
  ].map((row) => [...row].map((c) => c === "1"));
}
// small-wins: end

function SelectionExample() {
  const selection = useBulkSelect(["nda"]);
  return <div><PickAll selection={selection} /><PickBox id="nda" label="Mutual NDA" selection={selection} /></div>;
}

function SelectionProviderExample() {
  const selection = useBulkSelect(["order"]);
  return <BulkSelectionProvider selection={selection}><PickAll /><PickBox id="order" label="Northwind order form" /></BulkSelectionProvider>;
}

function ActivityDrawer() {
  const [open, setOpen] = useState(false);
  return <>
    <Button onClick={() => setOpen(true)}>Show activity</Button>
    <Drawer open={open} onClose={() => setOpen(false)}>
      <DrawerHeader title="Activity" subtitle="Mutual NDA, Lumenworks" />
      <Timeline timeZone="Europe/London"><TimelineEvent at="2026-11-02T11:42:00Z" title="Signed" by="Priya Raman">Mutual NDA, Lumenworks</TimelineEvent></Timeline>
    </Drawer>
  </>;
}

function RevokeLink() {
  const [open, setOpen] = useState(false);
  return <>
    <Button variant="danger" onClick={() => setOpen(true)}>Revoke link</Button>
    <ConfirmDialog open={open} title="Revoke Marcus Ellery's signing link?" message="The link stops working at once." confirmLabel="Revoke link" onConfirm={() => setOpen(false)} onCancel={() => setOpen(false)} />
  </>;
}

function VoidDocument({ onVoid }: { onVoid: () => void }) {
  const confirm = useConfirm();
  return <Button variant="danger" onClick={async () => {
    if (await confirm({ title: "Void Mutual NDA, Lumenworks?", message: "Priya Raman's signature will be discarded. This can't be undone.", confirmLabel: "Void document" })) onVoid();
  }}>Void document</Button>;
}

function SignerChoices() {
  const anchor = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [signer, setSigner] = useState("");
  const options = [{ value: "priya", label: "Priya Raman", detail: "priya@lumenworks.example" }, { value: "marcus", label: "Marcus Ellery", detail: "marcus@lumenworks.example" }];
  return <div>
    <Input ref={anchor} aria-label="Signer" placeholder="Choose a signer" value={signer} readOnly role="combobox" aria-expanded={open} aria-controls="signer-choices" onFocus={() => setOpen(true)} onBlur={() => setOpen(false)} />
    {open && <ChoosingList id="signer-choices" label="Signers" anchor={anchor} options={options} active={active} onActive={setActive} onPick={option => { setSigner(option.label); setOpen(false); }} />}
  </div>;
}

function ProductRail() {
  return <Rail label="Corsac" storageKey="corsac:rail" skipTo="#main" pinnable
    brand={{ href: "/", name: "Corsac Sign", lockup: <img src="/brand/lockup-on-dark.svg" alt="" />, lockupOnLight: <img src="/brand/lockup-on-light.svg" alt="" height={22} />, mark: <img src="/brand/head.svg" alt="" width={32} height={32} />, topbarMark: <img src="/brand/head.svg" alt="" height={22} /> }}
    groups={[{ label: "Work", items: [{ href: "/documents", label: "Documents", icon: <Icon name="file-text" />, active: true, badge: 3 }, { href: "/templates", label: "Templates", icon: <Icon name="layout-template" />, active: false }] }]}
    account={{ name: "Dana Whitfield", email: "dana@northwind.example", role: "Admin", signOutAction: "/logout" }} />;
}

function ReportFromHere() {
  const [open, setOpen] = useState(false);
  return <>
    <Button onClick={() => setOpen(true)}>Report a problem</Button>
    {open && <BugReportDialog route="/documents/mutual-nda" onClose={() => setOpen(false)} />}
  </>;
}

function NotesPane() {
  const frame = useRef<HTMLDivElement>(null);
  const pane = useRef<HTMLDivElement>(null);
  return <div ref={frame} style={{ display: "flex", minHeight: 96, border: "1px solid var(--fx-line)", borderRadius: 8 }}>
    <div ref={pane} id="notes-pane" style={{ width: "var(--notes-width, 200px)", padding: 12 }}>Notes</div>
    <PaneHandle label="Resize notes" controls="notes-pane" variable="--notes-width" storageKey="showroom:notes-width" min={160} max={320} initial={200} target={() => pane.current} scope={() => frame.current} side="start" className="fx-split-handle" />
    <div style={{ flex: 1, padding: 12 }}>Mutual NDA, Lumenworks</div>
  </div>;
}

function ServerAccordion() {
  return <>
    <div id="signing-questions" className="fx-accordion">
      <details className="fx-accordion-item" data-value="who"><summary className="fx-accordion-summary">Who needs to sign?</summary><p>Priya Raman and Marcus Ellery.</p></details>
      <details className="fx-accordion-item" data-value="after"><summary className="fx-accordion-summary">What happens after signing?</summary><p>Each signer receives a completed copy.</p></details>
    </div>
    <AccordionBehaviour id="signing-questions" type="single" />
  </>;
}


function MutualNdaRows() {
  return <TableScroller wide={1} label="Documents">
    <table className="fx-table">
      <thead><tr><th>Name</th><th>Status</th></tr></thead>
      <tbody><OpenRow href="#/table-kit"><td><a href="#/table-kit">Mutual NDA</a></td><td>Signed</td></OpenRow></tbody>
    </table>
  </TableScroller>;
}

/** The slice of Tiptap's editor the toolbar needs; a product passes its own `useEditor()` result. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type TiptapLike = { isActive(name: string, attrs?: object): boolean; chain(): any; can(): any; getAttributes(name: string): { href?: string } };
// A stand-in for `useEditor()` so the catalogue can draw the chrome without an engine: nothing is active and every command can run.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const anyStep: any = new Proxy({}, { get: (_, name) => name === "run" ? () => true : () => anyStep });
const editor: TiptapLike = { isActive: () => false, chain: () => anyStep, can: () => ({ chain: () => anyStep }), getAttributes: () => ({}) };

/** Fennec and Vulpes answer the editor chrome from Tiptap: what is on, what can run, run it. */
function tiptapCommands(tiptap: TiptapLike) {
  type Attrs = { level?: 1 | 2 | 3; href?: string };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const step = (chain: any, command: string, attrs: Attrs = {}) => ({
    paragraph: () => chain.setParagraph(), heading: () => chain.toggleHeading({ level: attrs.level ?? 2 }),
    bold: () => chain.toggleBold(), italic: () => chain.toggleItalic(), underline: () => chain.toggleUnderline(), strike: () => chain.toggleStrike(), code: () => chain.toggleCode(),
    bulletList: () => chain.toggleBulletList(), orderedList: () => chain.toggleOrderedList(), blockquote: () => chain.toggleBlockquote(),
    link: () => chain.extendMarkRange("link").setLink({ href: attrs.href ?? "" }), unlink: () => chain.extendMarkRange("link").unsetLink(),
    undo: () => chain.undo(), redo: () => chain.redo(),
  } as Record<string, () => { run(): boolean }>)[command]!();
  return {
    isActive: (command: string, attrs?: Attrs) => tiptap.isActive(command, attrs),
    can: (command: string, attrs?: Attrs) => step(tiptap.can().chain().focus(), command, attrs).run(),
    run: (command: string, attrs?: Attrs) => { step(tiptap.chain().focus(), command, attrs).run(); },
    linkAt: () => tiptap.getAttributes("link").href,
  };
}

/** A slash list driven from the editor's own keydown, as Tiptap's suggestion utility hands it a query and a caret. */

/** Typed examples are also the source for generated, copyable usage. */
/** The rail head is the byline's one surface, so its example carries the rail's
 *  own canvas: the dark byline master is light ink, invisible on paper. */
function RailLockupDemo() {
  return <div className="fx-rail" style={{ display: "inline-flex", position: "static", height: "auto", width: "auto", padding: "16px 20px", border: 0, borderRadius: 10, alignItems: "center" }}><ProductLockup app="fennec" byline /></div>;
}

/** ThemeMenu as a rail foot carries it: the product holds the preference. */
function ThemeMenuDemo() {
  const [pref, setPref] = useState<"system" | "light" | "dark">("system");
  return <div className="fx-rail" style={{ display: "flex", position: "static", height: "auto", width: 72, padding: 12, boxSizing: "border-box", border: 0, justifyContent: "center" }}><ThemeMenu value={pref} onValueChange={setPref} /></div>;
}

function example(page: string, section: string, module: string, name: string, preview: ReactNode) {
  return { page, section, key: `${module}/${name}`, name, preview };
}
export const EXAMPLES = [
  example("/frame-kit", "UpdateMark", "Updates", "UpdateMark", <UpdateMark app="recall" />),
  example("/frame-kit", "UpdateBanner", "Updates", "UpdateBanner", <UpdateBanner product="showroom" app="recall" enabled={false} />),
  example("/frame-kit", "UpdatesPanel", "Updates", "UpdatesPanel", <UpdatesPanel app="recall" endpoint="/api/settings/updates" />),
  example("/forms", "Field", "Form", "Field", <Field label="Work email" hint="We send the signing link here."><Input type="email" name="email" /></Field>),
  example("/forms", "Input", "inputs", "Input", <Input aria-label="Document name" name="name" placeholder="Mutual NDA" />),
  example("/forms", "SearchInput", "inputs", "SearchInput", <SearchInput aria-label="Search documents" placeholder="Search documents" />),
  example("/forms", "PasswordInput", "inputs", "PasswordInput", <PasswordInput aria-label="Password" name="password" autoComplete="new-password" />),
  example("/forms", "NumberInput", "inputs", "NumberInput", <NumberInput aria-label="Reminder days" name="days" min={1} max={14} defaultValue="3" />),
  example("/forms", "Textarea", "inputs", "Textarea", <Textarea aria-label="Signing instructions" name="instructions" autoGrow maxLength={500} showCount />),
  example("/forms", "Checkbox", "Choice", "Checkbox", <Checkbox label="Email me a signed copy" name="copy" />),
  example("/forms", "CheckboxGroup", "Choice", "CheckboxGroup", <CheckboxGroup label="Notifications" name="notifications" options={[{ value: "signed", label: "Document signed" }, { value: "viewed", label: "Document viewed" }]} />),
  example("/forms", "Radio", "Choice", "Radio", <Radio label="Invite by email" name="delivery" value="email" />),
  example("/forms", "RadioGroup", "Choice", "RadioGroup", <RadioGroup label="Delivery" name="delivery" options={[{ value: "email", label: "Email" }, { value: "link", label: "Link" }]} />),
  example("/forms", "RadioCards", "Choice", "RadioCards", <RadioCards label="Access" name="access" options={[{ value: "team", label: "Team", description: "Everyone in this workspace" }, { value: "private", label: "Private", description: "Only invited people" }]} />),
  example("/forms", "Switch", "Choice", "Switch", <Switch label="Send reminders" name="reminders" defaultChecked />),
  example("/forms", "Fieldset", "FormLayout", "Fieldset", <Fieldset legend="Delivery"><Checkbox label="Include audit trail" name="audit" /></Fieldset>),
  example("/forms", "FormGrid", "FormLayout", "FormGrid", <FormGrid><Field label="Company name"><Input name="company" /></Field><Field label="Email domain" hint="Leave blank for invitation-only access."><Input name="domain" /></Field></FormGrid>),
  example("/forms", "FormSection", "FormLayout", "FormSection", <FormSection title="Workspace" description="The name your team sees."><Field label="Name"><Input name="workspace" /></Field></FormSection>),
  example("/forms", "FormActions", "FormLayout", "FormActions", <FormActions><Button type="button">Cancel</Button><Button type="submit" variant="primary">Save changes</Button></FormActions>),
  example("/forms", "Kbd", "Kbd", "Kbd", <Kbd keys={["mod", "K"]} />),
  example("/forms", "Link", "Link", "Link", <Link href="/documents">View documents</Link>),
  example("/forms", "Spinner", "Spinner", "Spinner", <Spinner label="Loading documents" />),
  example("/forms", "VisuallyHidden", "Spinner", "VisuallyHidden", <Button><Icon name="plus" /><VisuallyHidden>Add document</VisuallyHidden></Button>),
  example("/frame-kit", "TopBar", "Frame", "TopBar", <TopBar crumbs={[{ label: "Documents", href: "/documents" }, { label: "Mutual NDA" }]} />),
  example("/frame-kit", "Breadcrumbs", "Frame", "Breadcrumbs", <Breadcrumbs items={[{ label: "Library", href: "/library" }, { label: "Agreements" }]} />),
  example("/frame-kit", "SyncState", "Frame", "SyncState", <SyncState tone="saved">All changes saved</SyncState>),
  example("/frame-kit", "SyncState", "SyncIcon", "SyncIcon", <SyncIcon tone="saved" draws><Icon name="check" /></SyncIcon>),
  example("/frame-kit", "HeadBand", "Frame", "HeadBand", <HeadBand composition="record"><PageHeader title="Mutual NDA" /></HeadBand>),
  example("/frame-kit", "ScopeLine", "Frame", "ScopeLine", <ScopeLine scope="This workspace">Updated just now</ScopeLine>),
  example("/frame-kit", "SectionHead", "Frame", "SectionHead", <SectionHead title="Signers" count={2} />),
  example("/frame-kit", "KeyFacts", "Frame", "KeyFacts", <KeyFacts items={[{ label: "Sent", value: "15 October" }, { label: "Owner", value: "Priya Raman" }]} />),
  example("/frame-kit", "Facts", "Frame", "Facts", <Facts items={[{ label: "Document", value: "Mutual NDA" }, { label: "Expires", value: "15 November" }]} />),
  example("/frame-kit", "SettingsRow", "Frame", "SettingsRow", <SettingsRow label="Email reminders" hint="Remind unsigned recipients." control={<Switch aria-label="Email reminders" />} />),
  example("/frame-kit", "SuiteManagedRow", "Frame", "SuiteManagedRow", <SuiteManagedRow label="Sign-in domains" value="acme.test" href="https://admin.example.test/setup" />),
  example("/frame-kit", "SettingsGroup", "Frame", "SettingsGroup", <SettingsGroup title="Notifications"><SettingsRow label="Daily digest" control={<Switch aria-label="Daily digest" />} /></SettingsGroup>),
  example("/frame-kit", "CopyRow", "Frame", "CopyRow", <CopyRow label="Signing link" value="https://sign.example/nda" />),
  example("/frame-kit", "PageHeader", "feedback", "PageHeader", <PageHeader title="Documents" description="Agreements waiting for a signature." />),
  example("/frame-kit", "HeadActions", "HeadActions", "HeadActions", <PageHeader title="New site openings" actions={<HeadActions primary={<Button variant="primary">Add people</Button>}><Button>Pause</Button><Button>Edit</Button></HeadActions>} />),
  example("/marks-kit", "Tag", "Marks", "Tag", <Tag hue="blue">Renewal</Tag>),
  example("/things-kit", "Face", "Marks", "Face", <Face name="Lumenworks Group" hue="rose" />),
  example("/work-kit", "BackgroundStatus", "BackgroundWork", "BackgroundStatus", <TopBar crumbs={[{ label: "Sales" }]} sync={<BackgroundStatus />} />),
  example("/marks-kit", "Dot", "Marks", "Dot", <Dot hue="blue">Legal</Dot>),
  example("/marks-kit", "Urgency", "Marks", "Urgency", <Urgency tone="urgent">Reply overdue</Urgency>),
  example("/marks-kit", "Threshold", "Marks", "Threshold", <Threshold>Reply within 4 hours</Threshold>),
  example("/marks-kit", "LogoTile", "Marks", "LogoTile", <LogoTile name="Northwind" kind="company" />),
  example("/marks-kit", "ProductMark", "Lockup", "ProductMark", <ProductMark app="corsac" size={24} />),
  example("/marks-kit", "SuiteHead", "SuiteHead", "SuiteHead", <SuiteHead app="recall" width={96} height={96} />),
  example("/marks-kit", "AppRecord", "OtherApp", "AppRecord", <AppRecord app="fennec" name="Northwind renewal" detail="At Proposal, with Priya Raman" href="https://crm.example.test/deals/dl_1" />),
  example("/marks-kit", "AppAction", "OtherApp", "AppAction", <AppAction app="fennec" size="sm">Add as a lead</AppAction>),
  example("/marks-kit", "FromApp", "OtherApp", "FromApp", <FromApp app="cape" href="https://calls.example.test/calls/1">From a call</FromApp>),
  example("/marks-kit", "madeInApp", "made-in-app", "madeInApp", <Button onClick={() => madeInApp({ app: "fennec", says: "Lead added", name: "Harbor Logistics", href: "https://crm.example.test/leads/1" })}>Add as a lead</Button>),
  example("/marks-kit", "AppsJoined", "OtherApp", "AppsJoined", <AppsJoined apps={["cape", "fennec"]} />),
  example("/marks-kit", "AppNote", "OtherApp", "AppNote", <AppNote app="communications" state="silent" />),
  example("/marks-kit", "HeadToy", "HeadToy", "HeadToy", <HeadToy app="recall" label="Poke Arctic" size={96} lines={["I took notes on that."]} />),
  example("/marks-kit", "ProductLockup", "Lockup", "ProductLockup", <RailLockupDemo />),
  example("/marks-kit", "CodefoxByline", "Lockup", "CodefoxByline", <CodefoxByline />),
  example("/marks-kit", "CodefoxWordmark", "Lockup", "CodefoxWordmark", <CodefoxWordmark />),
  example("/marks-kit", "Person", "Avatar", "Person", <Person name="Priya Raman" detail="Signer" />),
  example("/marks-kit", "Avatar", "Avatar", "Avatar", <Avatar name="Priya Raman" label="Priya Raman" />),
  example("/marks-kit", "Chip", "controls", "Chip", <Chip tone="success" icon={<Icon name="check" />}>Signed</Chip>),
  example("/marks-kit", "MenuButton", "Popover", "MenuButton", <Menu><MenuButton label="Sort" value="Newest" /><MenuContent><MenuRadioGroup defaultValue="newest"><MenuRadioItem value="newest">Newest</MenuRadioItem><MenuRadioItem value="oldest">Oldest</MenuRadioItem></MenuRadioGroup></MenuContent></Menu>),
  example("/marks-kit", "MenuSeparator", "Popover", "MenuSeparator", <Menu><MenuButton label="Actions" /><MenuContent><MenuItem>Download</MenuItem><MenuSeparator /><MenuItem tone="danger">Delete draft</MenuItem></MenuContent></Menu>),
  example("/marks-kit", "MenuLabel", "Popover", "MenuLabel", <Menu><MenuButton label="Actions" /><MenuContent><MenuLabel>Document</MenuLabel><MenuItem>Download</MenuItem></MenuContent></Menu>),
  example("/marks-kit", "MenuRadioGroup and MenuRadioItem", "Popover", "MenuRadioGroup", <Menu><MenuButton label="Sort" value="Newest" /><MenuContent><MenuRadioGroup defaultValue="newest"><MenuRadioItem value="newest">Newest</MenuRadioItem><MenuRadioItem value="oldest">Oldest</MenuRadioItem></MenuRadioGroup></MenuContent></Menu>),
  example("/marks-kit", "MenuSub, MenuSubTrigger and MenuSubContent", "Popover", "MenuSub", <Menu><MenuButton label="Deal actions" /><MenuContent><MenuItem>Open deal</MenuItem><MenuSub><MenuSubTrigger>Move to stage</MenuSubTrigger><MenuSubContent><MenuItem>Proposal</MenuItem><MenuItem>Negotiation</MenuItem></MenuSubContent></MenuSub></MenuContent></Menu>),
  example("/marks-kit", "MenuSub, MenuSubTrigger and MenuSubContent", "Popover", "MenuSubTrigger", <Menu><MenuButton label="Deal actions" /><MenuContent><MenuSub><MenuSubTrigger>Share</MenuSubTrigger><MenuSubContent><MenuItem>Copy link</MenuItem></MenuSubContent></MenuSub></MenuContent></Menu>),
  example("/marks-kit", "MenuSub, MenuSubTrigger and MenuSubContent", "Popover", "MenuSubContent", <Menu><MenuButton label="Deal actions" /><MenuContent><MenuSub><MenuSubTrigger>Move to stage</MenuSubTrigger><MenuSubContent aria-label="Move to stage"><MenuRadioGroup aria-label="Stage" defaultValue="proposal"><MenuRadioItem value="proposal">Proposal</MenuRadioItem><MenuRadioItem value="won">Won</MenuRadioItem></MenuRadioGroup></MenuSubContent></MenuSub></MenuContent></Menu>),
  example("/marks-kit", "MenuRadioGroup and MenuRadioItem", "Popover", "MenuRadioItem", <Menu><MenuButton label="Sort" value="Newest" /><MenuContent><MenuRadioGroup defaultValue="newest"><MenuRadioItem value="newest">Newest</MenuRadioItem><MenuRadioItem value="oldest">Oldest</MenuRadioItem></MenuRadioGroup></MenuContent></Menu>),
  example("/feedback-kit", "TodayPanel", "TodayPanel", "TodayPanel", <TodayPanel source={{ url: "/api/today", signIn: "/signin?next=/today" }} />),
  example("/feedback-kit", "Alert", "Notice", "Alert", <Alert tone="warning" title="Signature needed">Marcus still has two fields to complete.</Alert>),
  example("/feedback-kit", "Toaster", "Toaster", "Toaster", <Toaster drawCheck />),
  example("/feedback-kit", "Banner", "Notice", "Banner", <Banner tone="info">Scheduled maintenance begins at 18:00.</Banner>),
  example("/feedback-kit", "PlaygroundNote", "PlaygroundNote", "PlaygroundNote", <PlaygroundNote href="#/feedback-kit" detail="Notetakers leave a call after 45 minutes.">Your own sandbox, filled with sample data. It clears after 14 days.</PlaygroundNote>),
  example("/feedback-kit", "Insight", "Notice", "Insight", <Insight title="Renewal looks likely" provenance={<MachineLine by="Meeting summary">Based on 3 calls</MachineLine>}>The team agreed a November start.</Insight>),
  example("/feedback-kit", "Progress", "Notice", "Progress", <Progress label="Uploading agreement" value={65} />),
  example("/feedback-kit", "ProgressRing", "Notice", "ProgressRing", <ProgressRing label="Completed fields" value={3} max={4} />),
  example("/feedback-kit", "LevelMeter", "LevelMeter", "LevelMeter", <LevelMeter segments={18} tone="ink" />),
  example("/feedback-kit", "Count", "Notice", "Count", <Count value={12} />),
  example("/feedback-kit", "Meter", "Notice", "Meter", <Meter label="Storage used" value={65} max={100} />),
  example("/feedback-kit", "RouteError", "Notice", "RouteError", <RouteError title="Could not load documents" hint="Try loading the list again." reset={() => {}} />),
  example("/feedback-kit", "NotFound", "Notice", "NotFound", <NotFound title="Document not found" hint="It may have moved." links={[{ href: "/documents", label: "View documents" }]} />),
  example("/feedback-kit", "NoAccess", "Notice", "NoAccess", <NoAccess title="This page is for admins" hint="Only an admin can open it. Ask an admin: Ada Admin." links={[{ href: "/documents", label: "Back to documents" }]} />),
  example("/feedback-kit", "ReadOnlyNote", "Notice", "ReadOnlyNote", <ReadOnlyNote>Set by this instance's configuration. Whoever runs it changes it there.</ReadOnlyNote>),
  example("/feedback-kit", "NavProgress", "Notice", "NavProgress", <NavProgress active label="Opening document" />),
  example("/feedback-kit", "RouteProgress", "RouteProgress", "RouteProgress", <RouteProgress label="Opening page" />),
  example("/feedback-kit", "AutoRefresh", "AutoRefresh", "AutoRefresh", <AutoRefresh everyMs={15_000} />),
  example("/navigation", "Tabs", "Tabs", "Tabs", <Tabs label="Document views" defaultValue="summary" items={[{ value: "summary", label: "Summary" }, { value: "audit", label: "Audit trail" }]}><TabPanel value="summary">Ready for signature.</TabPanel><TabPanel value="audit">Invitation sent today.</TabPanel></Tabs>),
  example("/navigation", "Pagination", "Navigation", "Pagination", <Pagination from={21} to={40} total={132} prevHref="?before=21" nextHref="?after=40" />),
  example("/navigation", "Steps", "Navigation", "Steps", <Steps items={[{ label: "Sent", status: "done" }, { label: "Signed", status: "current" }]} />),
  example("/navigation", "Accordion", "Navigation", "Accordion", <Accordion items={[{ value: "signers", title: "Who needs to sign?", content: "Priya and Marcus." }]} />),
  example("/table-kit", "Table", "Table", "Table", <Table caption="Documents"><THead><Tr><Th>Name</Th><Th>Status</Th></Tr></THead><TBody><Tr><Td>Mutual NDA</Td><Td>Signed</Td></Tr></TBody></Table>),
  example("/table-kit", "IdentCell", "Table", "IdentCell", <IdentCell title="Mutual NDA" sub="DOC-1042" mono />),
  example("/table-kit", "PickAll and PickBox", "Selection", "PickAll", <SelectionExample />),
  example("/table-kit", "PickAll and PickBox", "Selection", "PickBox", <SelectionExample />),
  example("/table-kit", "BulkBar", "Selection", "BulkBar", <BulkBar count={2} total={12} onClear={() => {}} actions={[{ label: "Download", onAction: () => {} }]} />),
  example("/table-kit", "Link filter figure", "Figures", "Figure", <Figure name="Awaiting signatures" value={4} filterHref="?status=pending" />),
  example("/lists-kit", "List", "List", "List", <List label="Documents"><ListItem title="Mutual NDA" sub="Sent today" href="/documents/nda" /></List>),
  example("/lists-kit", "ListGroup", "List", "ListGroup", <List label="Recent meetings"><ListGroup label="Today" count={1}><ListItem title="Pricing review" href="/meetings/review" /></ListGroup></List>),
  example("/lists-kit", "Card", "controls", "Card", <Card title="Mutual NDA" subtitle="Two signers"><CardBody>Waiting for Marcus.</CardBody></Card>),
  example("/lists-kit", "CardHeader", "Card", "CardHeader", <Card><CardHeader title="Mutual NDA" count={2} /><CardBody>Signatures in progress.</CardBody></Card>),
  example("/lists-kit", "CardBody", "Card", "CardBody", <Card><CardBody reading>Keep the agreement and its audit trail together.</CardBody></Card>),
  example("/lists-kit", "CardFooter", "Card", "CardFooter", <Card><CardBody>All fields complete.</CardBody><CardFooter actions={<Button>Download</Button>} /></Card>),
  example("/lists-kit", "CardSep and SubHead", "Card", "CardSep", <Card><CardBody><SubHead>Agreed</SubHead>UK hosting.</CardBody><CardSep /><CardBody>Review on 3 November.</CardBody></Card>),
  example("/lists-kit", "CardSep and SubHead", "Card", "SubHead", <Card><CardBody><SubHead>Agreed</SubHead>UK hosting.</CardBody><CardSep /><CardBody>Review on 3 November.</CardBody></Card>),
  example("/lists-kit", "SortableList", "SortableList", "SortableList", <SortableList label="Signing order" defaultItems={[{ id: "priya", label: "Priya" }, { id: "marcus", label: "Marcus" }]} renderItem={item => item.label} />),
  example("/lists-kit", "HoverCard", "HoverCard", "HoverCard", <HoverCard trigger={<a href="/people/priya">Priya Raman</a>} content={<Person name="Priya Raman" detail="Legal reviewer" />} />),
  example("/lists-kit", "LocalTime", "LocalTime", "LocalTime", <LocalTime at="2026-11-02T11:30:00Z" format="datetime" />),
  example("/choosing-kit", "Combobox", "Combobox", "Combobox", <Combobox label="Owner" name="owner" options={[{ value: "priya", label: "Priya Raman" }, { value: "marcus", label: "Marcus Ellery" }]} />),
  example("/choosing-kit", "TagInput and MultiSelect", "TagInput", "TagInput", <TagInput label="Categories" name="categories" options={[{ value: "renewal", label: "Renewal" }]} />),
  example("/choosing-kit", "TagInput and MultiSelect", "TagInput", "MultiSelect", <MultiSelect label="Categories" name="categories" options={[{ value: "renewal", label: "Renewal" }]} />),
  example("/choosing-kit", "MentionsTextarea", "Mentions", "MentionsTextarea", <MentionsTextarea label="Internal note" people={[{ id: "priya", name: "Priya Raman" }]} />),
  example("/choosing-kit", "ToggleButton", "Toggle", "ToggleButton", <ToggleButton label="Require signature" defaultPressed />),
  example("/choosing-kit", "ToggleGroup", "Toggle", "ToggleGroup", <ToggleGroup type="single" label="Alignment" items={[{ value: "left", label: "Left" }, { value: "centre", label: "Centre" }]} defaultValue="left" />),
  example("/choosing-kit", "Slider", "Slider", "Slider", <Slider label="Reminder window" min={1} max={14} />),
  example("/choosing-kit", "ColourPicker", "ColourPicker", "ColourPicker", <ColourPicker label="Company colour" swatches={[]} native />),
  example("/choosing-kit", "Segmented link mode", "Filter", "Segmented", <Segmented label="View" defaultValue="all" options={[{ value: "all", label: "All", href: "?view=all" }, { value: "mine", label: "Mine", href: "?view=mine" }]} />),
  example("/choosing-kit", "Segmented link mode", "SegmentedLinks", "SegmentedLinks", <SegmentedLinks label="Opportunity view" value="board" href={view => `/choosing-kit?view=${view}`} options={[{ value: "board", label: "Board" }, { value: "table", label: "Table" }]} />),
  example("/icons", "Find an icon", "icons", "Icon", <Icon name="signature" />),
  example("/icons", "Provider marks", "icons", "GoogleMark", <Button size="touch" leading={<GoogleMark />}>Continue with Google</Button>),
  example("/icons", "Provider marks", "icons", "MicrosoftMark", <Button size="touch" leading={<MicrosoftMark />}>Continue with Microsoft</Button>),
  example("/icons", "Service marks", "ServiceMark", "ServiceMark", <span><ServiceMark service="slack" /> Slack</span>),
  example("/actions-kit", "Button", "controls", "Button", <Button variant="primary" leading={<Icon name="send" />}>Send for signature</Button>),
  example("/actions-kit", "IconButton", "controls", "IconButton", <IconButton aria-label="Copy signing link"><Icon name="copy" /></IconButton>),
  example("/actions-kit", "Dialog", "Dialog", "Dialog", <Dialog><DialogTrigger className={buttonClass({ variant: "primary" })}>Send for signature</DialogTrigger><DialogContent><form><DialogTitle>Send Mutual NDA, Lumenworks</DialogTitle><DialogDescription>Priya Raman signs first, then Marcus Ellery.</DialogDescription><Field label="Message to signers"><Textarea name="message" /></Field><DialogFooter><DialogClose className={buttonClass()}>Cancel</DialogClose><Button type="submit" variant="primary">Send to 2 signers</Button></DialogFooter></form></DialogContent></Dialog>),
  example("/actions-kit", "Drawer", "Dialog", "Drawer", <ActivityDrawer />),
  example("/actions-kit", "ConfirmDialog and useConfirm", "Dialog", "ConfirmProvider", <ConfirmProvider><VoidDocument onVoid={() => {}} /></ConfirmProvider>),
  example("/actions-kit", "ConfirmDialog and useConfirm", "Dialog", "ConfirmDialog", <RevokeLink />),
  example("/actions-kit", "Popover", "Popover", "Popover", <Popover><PopoverTrigger className={buttonClass()}>Signing order</PopoverTrigger><PopoverContent aria-label="Signing order"><Person name="Priya Raman" detail="Signed at 11:42" /></PopoverContent></Popover>),
  example("/actions-kit", "Tooltip", "Popover", "Tooltip", <Tooltip content="Copy signing link"><IconButton aria-label="Copy signing link"><Icon name="copy" /></IconButton></Tooltip>),
  example("/instruments-kit", "Tiles", "Figures", "Tiles", <Tiles label="Conversations at a glance"><Figure lead name="Open conversations" value={12} unit="not resolved" href="/inbox" /><Figure name="Unassigned" value={3} tone="attention" act href="/inbox?assignee=none" /></Tiles>),
  example("/instruments-kit", "Tiles", "Figures", "Figure", <Figure name="Reply overdue" value={2} unit="past 1 hour" detail="None past the 4 hour breach yet" tone="attention" href="/inbox?overdue=1" />),
  example("/instruments-kit", "StatTile", "feedback", "StatTile", <StatTile label="Awaiting signature" value="4" tone="warning" hint="Oldest sent 6 days ago" href="/documents?status=sent" />),
  example("/instruments-kit", "MachineLine", "MachineLine", "MachineLine", <MachineLine when="yesterday 11:33" dateTime="2026-11-01T11:33">Arctic, from the 26 transcript turns</MachineLine>),
  example("/instruments-kit", "NowRule", "Now", "NowRule", <NowRule label="now 11:43">next meeting in 17 minutes</NowRule>),
  example("/instruments-kit", "WaitGauge", "Now", "WaitGauge", <WaitGauge elapsed={115} line={60} breach={240}>Waiting 1h 55m</WaitGauge>),
  example("/instruments-kit", "Help", "Help", "Help", <Help about={<p>The conversations waiting in your inbox and how long each has waited.</p>} shortcuts={[everywhere(goToLetters([{ label: "Inbox" }, { label: "People" }]), { mac: isMac() })]} docs={null} />),
  example("/instruments-kit", "EmptyState", "feedback", "EmptyState", <EmptyState filtered title="No documents match" hint="Nothing is declined in the last 30 days." action={<Button size="sm">Clear filters</Button>} />),
  example("/forms", "Input", "controls", "Select", <Select aria-label="Document type"><option value="nda">NDA</option><option value="order">Order form</option></Select>),
  example("/table-kit", "A forms list", "Filter", "FilterMenu", <FilterMenu facets={[{ name: "status", label: "Status", options: [{ value: "signed", label: "Signed" }] }]} />),
  example("/marks-kit", "Avatar", "Avatar", "AvatarStack", <AvatarStack people={[{ name: "Priya Raman" }, { name: "Marcus Ellery" }]} />),
  example("/marks-kit", "Avatar", "PersonHueSurface", "PersonHueSurface", <PersonHueSurface><Avatar name="Priya Raman" hue="azure" person="p.raman@lumenworks.example" /><Avatar name="Marcus Ellery" hue="azure" person="m.ellery@northwind.example" /></PersonHueSurface>),

  example("/files-kit", "CodeText", "copy", "CopyButton", <CopyButton value="https://sign.example/nda" label="Copy signing link" />),
  example("/files-kit", "CodeText", "copy", "CopyField", <div style={{ display: "grid", gap: 12 }}><CopyField value="https://sign.example/nda" label="Signing link" /><CopyField prose value={"Our workshop is open on Saturday from 10.\nCome and sit on every stool."} label="Its words" /></div>),
  example("/forms", "Field", "controls", "Label", <div><Label htmlFor="example-title">Document title</Label><Input id="example-title" name="title" /></div>),
  example("/forms", "Field", "controls", "FieldError", <div><Input aria-label="Work email" aria-invalid aria-describedby="example-error" /><FieldError id="example-error">Enter a work email address.</FieldError></div>),
  example("/table-kit", "Table", "Table", "TableSkeleton", <Table caption="Loading documents" aria-busy><TBody><TableSkeleton columns={2} rows={3} /></TBody></Table>),
  example("/table-kit", "Table", "Table", "TableEmpty", <Table caption="Documents"><TBody><TableEmpty columns={2} title="No documents yet" hint="Create your first agreement." /></TBody></Table>),
  example("/instruments-kit", "NowRule", "Now", "NowTag", <NowTag>Now</NowTag>),
  example("/instruments-kit", "NowRule", "Now", "NowLine", <div style={{ position: "relative", height: 80 }}><NowLine left="50%" label="Now" /></div>),
  example("/charts-kit", "The same readings at two widths", "ChartFrame", "ChartFrame", <ChartFrame height={240}>{width => <BarChart label="Signed documents by week" width={width} height={240} categories={["26 Oct", "2 Nov"]} series={[{ label: "Signed", values: [8, 12] }]} />}</ChartFrame>),
  example("/charts-kit", "Fluid bar list", "FluidCharts", "FluidBarList", <div style={{ maxWidth: 360 }}><FluidBarList share rows={[{ label: "Referral", value: 42, href: "/leads?source=referral" }, { label: "Website", value: 31, tone: "success" }, { label: "Cold outreach", value: 12, tone: "warning", meta: "3 replied" }, { label: "Event", value: 5, tone: "danger" }]} /></div>),
  example("/charts-kit", "Fluid stack bar", "FluidCharts", "FluidStackBar", <div style={{ maxWidth: 360 }}><FluidStackBar parts={[{ key: "won", label: "Won", value: 38, tone: "success" }, { key: "lost", label: "Lost", value: 12, tone: "danger" }, { key: "open", label: "Open", value: 50, tone: "neutral" }]} /></div>),
  example("/charts-kit", "Fluid columns", "FluidCharts", "FluidColumns", <div style={{ maxWidth: 480 }}><FluidColumns label="Won and weighted by month" format={(v) => String(v)} legend={[{ key: "won", label: "Won", tone: "success" }, { key: "wtd", label: "Weighted", tone: "accent" }]} groups={[{ label: "Jan", bars: [{ key: "won", value: 12, tone: "success" }, { key: "wtd", value: 8, tone: "accent" }] }, { label: "Feb", bars: [{ key: "won", value: 20, tone: "success" }, { key: "wtd", value: 14, tone: "accent" }] }, { label: "Mar", bars: [{ key: "won", value: 9, tone: "success" }, { key: "wtd", value: 17, tone: "accent" }] }]} /></div>),
  example("/charts-kit", "Fluid trend", "FluidCharts", "FluidTrend", <div style={{ maxWidth: 480 }}><FluidTrend label="Days to close" format={(v) => `${v}d`} points={[{ label: "Jul", value: 41 }, { label: "Aug", value: 38 }, { label: "Sep", value: 44 }, { label: "Oct", value: 32 }]} /></div>),
  example("/charts-kit", "Fluid dial and spark", "FluidCharts", "FluidGauge", <div style={{ display: "grid", gap: 16, maxWidth: 240 }}><FluidGauge pct={72} caption="of target" /><FluidSpark values={[2, 4, 3, 7, 9, 6]} label="Replies" /></div>),
  example("/charts-kit", "Fluid dial and spark", "FluidCharts", "FluidSpark", <div style={{ maxWidth: 240 }}><FluidSpark values={[2, 4, 3, 7, 9, 6]} label="Replies this week" /></div>),
  example("/charts-kit", "Fluid stage bars and delta", "FluidCharts", "FluidStageBars", <div style={{ maxWidth: 420 }}><FluidStageBars rows={[{ label: "Qualified", value: 120000, weighted: 24000, valueLabel: "$120k" }, { label: "Proposal", value: 80000, weighted: 40000, valueLabel: "$80k" }, { label: "Negotiation", value: 45000, weighted: 36000, valueLabel: "$45k" }]} /></div>),
  example("/charts-kit", "Fluid stage bars and delta", "FluidCharts", "FluidDelta", <span>42 calls <FluidDelta value={12} suffix="%" /></span>),
  example("/charts-kit", "Fluid loading shapes", "FluidCharts", "FluidChartSkeleton", <div style={{ display: "grid", gap: 16, maxWidth: 420 }}><FluidChartSkeleton form="bars" rows={4} /><FluidChartSkeleton form="trend" height={120} /></div>),
  example("/charts-kit", "Sparkline", "Charts", "Sparkline", <ChartFrame height={36} defaultWidth={140}>{width => <Sparkline label="Replies over seven days" width={width} values={[2, 4, 1, 3, 5, 4, 6]} />}</ChartFrame>),
  example("/charts-kit", "HBars", "Charts", "HBars", <ChartFrame height={80}>{width => <HBars label="Responses by team" width={width} ordered rows={[{ label: "Sales", value: 18 }, { label: "Operations", value: 24 }]} />}</ChartFrame>),
  example("/charts-kit", "Funnel", "Charts", "Funnel", <ChartFrame height={192}>{width => <Funnel label="October outreach" width={width} steps={[{ label: "Contacted", value: 80 }, { label: "Replied", value: 32 }, { label: "Meeting booked", value: 12 }]} />}</ChartFrame>),
  example("/charts-kit", "DivergingBars", "Charts", "DivergingBars", <DivergingBars label="Satisfaction by area" categories={["Very unhappy", "Unhappy", "Neutral", "Happy", "Very happy"]} rows={[{ label: "Onboarding", values: [9, 34, 35, 39, 15] }, { label: "Support", values: [9, 21, 51, 37, 14] }]} />),
  example("/charts-kit", "PartsBar", "Charts", "PartsBar", <ChartFrame height={14}>{width => <PartsBar label="Invitation channels" width={width} parts={[{ label: "Email", value: 24 }, { label: "Shared link", value: 16 }]} />}</ChartFrame>),
  example("/charts-kit", "Legend", "Charts", "Legend", <Legend items={[{ label: "Signed", value: 12, series: 1 }, { label: "Awaiting signature", value: 4, series: 2 }]} />),
  example("/charts-kit", "BarChart", "Charts", "BarChart", <ChartFrame height={240}>{width => <BarChart label="Completed meetings" width={width} height={240} categories={["September", "October"]} series={[{ label: "Meetings", values: [18, 26] }]} />}</ChartFrame>),
  example("/charts-kit", "LineChart", "Charts", "LineChart", <ChartFrame height={240}>{width => <LineChart label="Weekly document opens" width={width} height={240} x={["19 Oct", "26 Oct", "2 Nov"]} series={[{ label: "Opens", values: [14, 22, 31] }]} />}</ChartFrame>),
  example("/charts-kit", "HeatGrid", "Charts", "HeatGrid", <ChartFrame height={112}>{width => <HeatGrid label="Replies by inbox and day" width={width} columns={["Monday", "Tuesday"]} rows={[{ label: "Support", values: [8, 12] }, { label: "Returns", values: [3, 6] }]} />}</ChartFrame>),
  example("/charts-kit", "ChartTip", "ChartTip", "ChartTip", <div style={{ position: "relative", height: 100 }}><ChartTip label="Call duration" defaultValue={0} viewBox={[300, 100]} points={[{ label: "Support call", x: 50, y: 50, values: [{ label: "Minutes", value: "6" }] }]} /></div>),
  example("/charts-kit", "Figure slots", "Figures", "Figure", <Figure name="Replies this week" value={25}><Sparkline label="Daily replies" values={[2, 4, 3, 7, 9]} interactive={false} /></Figure>),
  example("/time-kit", "Timeline", "Timeline", "Timeline", <Timeline timeZone="Europe/London"><TimelineEvent at="2026-11-02T11:42:00Z" title="Agreement signed" by="Priya Raman">The signed copy is ready to download.</TimelineEvent></Timeline>),
  example("/time-kit", "Timeline", "Timeline", "TimelineEvent", <Timeline><TimelineEvent at="2026-11-02T09:15:00Z" title="Invitation sent" by="Marcus Ellery">Dana received the onboarding agreement.</TimelineEvent></Timeline>),
  example("/time-kit", "Timeline", "ReaderTimeline", "ReaderTimeline", <ReaderTimeline order="descending" groupBy="day" events={[{ key: 2, at: "2026-11-02T11:42:00Z", title: "Published version 3", by: "Priya Raman", fold: true, foldLabel: "Details", children: "Rewrote the refund section." }, { key: 1, at: "2026-11-01T09:15:00Z", title: "Created the page", by: "Dana Whitfield" }]} />),
  example("/time-kit", "Transcript", "Transcript", "Transcript", <Transcript defaultCurrent={0} onRenameSpeaker={speaker => console.info(`Rename ${speaker.name}`)}><Utterance at={0} speaker={{ name: "Priya Raman" }}>We can begin onboarding on Monday.</Utterance><Utterance at={8} speaker={{ name: "Marcus Ellery" }}>I will send the agreement today.</Utterance></Transcript>),
  example("/time-kit", "Transcript", "Transcript", "Utterance", <Transcript><Utterance at={42} speaker={{ name: "Dana Chen", role: "Customer" }}>Please include the support schedule.</Utterance></Transcript>),
  example("/time-kit", "Transcript", "Transcript", "TranscriptNote", <Transcript><Utterance at={12} speaker={{ name: "Dana Chen", role: "Customer" }}>Could you hold a moment?</Utterance><TranscriptNote>On hold 0:14–0:52</TranscriptNote></Transcript>),
  example("/time-kit", "Span lanes", "SpanLanes", "SpanLanes", <SpanLanes label="Support call recording" duration={120} now={45} lanes={[{ name: "Priya Raman", detail: "Northwind", spans: [{ from: 0, to: 35 }, { from: 62, to: 120 }] }]} />),
  example("/time-kit", "Time axis", "Now", "TimeAxis", <TimeAxis label="Agreement milestones" span={{ start: 1793577600000, end: 1794182400000 }} now={1793664000000} nowLabel="Now" settle lanes={[{ id: "nda", name: "Mutual NDA", marks: [{ at: 1793836800000, label: "Signature due" }] }]} />),
  example("/files-kit", "FileDrop", "FileDrop", "FileDrop", <FileDrop name="agreement" label="Drop or paste the signed agreement" accept="application/pdf" maxSize={10000000} />),
  example("/files-kit", "FileList", "FileDrop", "FileList", <FileList files={[{ id: "nda", name: "Mutual NDA.pdf", type: "application/pdf", size: 248000, status: "done" }]} />),
  example("/files-kit", "ImageUpload", "FileDrop", "ImageUpload", <ImageUpload name="logo" label="Workspace logo" maxSize={2000000} />),
  example("/files-kit", "Attachment", "Attachment", "Attachment", <Attachment name="Support handover.txt" type="text/plain" size={24} href="data:text/plain,Call%20back%20Dana%20on%20Tuesday" />),
  example("/files-kit", "CodeBlock", "CodeBlock", "CodeBlock", <CodeBlock label="Agreement event" language="json" code={'{ "document": "NDA-1042", "status": "signed" }'} />),
  example("/files-kit", "CodeText", "CodeBlock", "CodeText", <p><CodeText text="Run `foxden email set`, then `foxden suite sync`." /></p>),
  example("/files-kit", "Waveform", "AudioPlayer", "Waveform", <Waveform label="Handover recording" duration={60} time={18} peaks={[0.1, 0.4, 0.8, 0.3, 0.6, 0.2]} />),
  example("/files-kit", "ListEditor", "ListEditor", "ListEditor", <ListEditor label="Follow-up tasks" name="tasks" defaultValue={["Send the support schedule", "Confirm the renewal date"]} addLabel="Add task" />),
  example("/dates-kit", "Calendar", "Calendar", "Calendar", <Calendar aria-label="Choose a meeting day" today="2026-11-02" defaultValue="2026-11-05" />),
  example("/dates-kit", "LocaleProvider", "locale", "LocaleProvider", <LocaleProvider locale="fr-FR" timeZone="Europe/Paris" messages={{ dates: { today: "Aujourd'hui", previousMonth: "Mois précédent", nextMonth: "Mois suivant" } }}><Calendar /></LocaleProvider>),
  example("/dates-kit", "DateInput", "DateField", "DateInput", <DateInput label="Agreement expires" name="expires" defaultValue="2026-12-01" />),
  example("/dates-kit", "DatePicker", "DateField", "DatePicker", <DatePicker label="Follow-up date" name="followUp" today="2026-11-02" defaultValue="2026-11-05" />),
  example("/dates-kit", "DateRangePicker", "DateField", "DateRangePicker", <DateRangePicker label="Reporting dates" name="period" today="2026-11-02" defaultValue={{ from: "2026-10-01", to: "2026-10-31" }} />),
  example("/dates-kit", "TimeInput", "DateField", "TimeInput", <TimeInput label="Meeting starts" name="starts" defaultValue="09:30" step={15} />),
  example("/dates-kit", "DateTimeField", "DateField", "DateTimeField", <DateTimeField label="Onboarding call" name="meeting" today="2026-11-02" timeZone="Europe/London" defaultValue="2026-11-05T09:30" />),
  example("/layouts-kit", "ListPane", "SplitPane", "ListPane", <ListPane title="Agreements" count={1}><List label="Agreements"><ListItem title="Northwind renewal" sub="Sent today" /></List></ListPane>),
  example("/layouts-kit", "SettingsMenu", "Layouts", "SettingsMenu", <SettingsMenu label="Settings" nav={settingsMenu({ manage: true, opensAdmin: true, current: "sharing", inAdmin: { people: "#admin-people", company: null }, serverUrl: "#admin-server", serverIcon: <Icon name="server" />, pages: [{ id: "account", group: "you", href: "#account", label: "Account", blurb: "Your name, and how you sign in.", icon: <Icon name="user-round" /> }, { id: "people", group: "workspace", href: "#people", label: "People", blurb: "Who can sign in.", manage: true, adminHolds: "people", icon: <Icon name="users" /> }, { id: "sharing", group: "workspace", href: "#sharing", label: "Sharing", blurb: "Who can see what you create.", icon: <Icon name="share-2" /> }, { id: "activity", group: "server", href: "#activity", label: "Activity log", blurb: "What changed.", manage: true, icon: <Icon name="activity" /> }, { id: "updates", group: "server", href: "#updates", label: "Updates", blurb: "The version running.", manage: true, alone: true, icon: <Icon name="refresh-cw" /> }] })} />),
  example("/layouts-kit", "SettingsLayout", "Layouts", "SettingsLayout", <SettingsLayout title="Workspace settings" nav={[{ group: "Workspace", items: [{ href: "#notifications", label: "Notifications", current: true }] }]}><SettingsSection id="notifications" title="Notifications"><Switch label="Email me when an agreement is signed" /></SettingsSection></SettingsLayout>),
  example("/layouts-kit", "SettingsSection", "Layouts", "SettingsSection", <SettingsSection title="Signing reminders" description="Choose when to contact unsigned recipients."><Switch label="Send a daily reminder" /></SettingsSection>),
  example("/layouts-kit", "DetailLayout", "Layouts", "DetailLayout", <DetailLayout main={<Card title="Northwind renewal"><CardBody>The procurement team is reviewing the agreement.</CardBody></Card>} asideTitle="Agreement details" asideTitleHidden aside={<Card><CardHeader title="Agreement details" /><CardBody><Facts items={[{ label: "Owner", value: "Priya Raman" }]} /></CardBody></Card>} />),
  example("/layouts-kit", "Workspace", "Layouts", "Workspace", <Workspace start={<p>Add a signature or date field.</p>} canvas={<Card title="Renewal agreement"><CardBody>Prepared for Northwind Outdoor.</CardBody></Card>} endLabel="Signers" endCount={2} endActions={<Button size="sm"><Icon name="user-plus" />Add recipient</Button>} end={<p>Select a field to edit its settings.</p>} />),
  example("/blocks-kit", "BlockCanvas", "BlockCanvas", "BlockCanvas", <BlockCanvas label="Email" blocks={[{ id: "heading", label: "Heading" }, { id: "text", label: "Text" }]} selected="text" renderBlock={block => <p>{block.label}</p>} onReorder={() => {}} onDuplicate={() => {}} onRemove={() => {}} onInsert={() => {}} />),
  example("/blocks-kit", "ImageGrid", "ImageGrid", "ImageGrid", <ImageGrid label="Your pictures" onPick={() => {}} images={[{ id: "tent", src: "/assets/tent.jpg", label: "tent-pitched.jpg", detail: "640 x 420" }]} />),
  example("/blocks-kit", "CropFrame", "CropFrame", "CropFrame", <CropFrame src="/assets/tent.jpg" label="Tent pitched by the lake" width={640} height={420} onAreaChange={() => {}} shapes={[{ id: "square", label: "Square", ratio: 1 }, { id: "portrait", label: "4:5", ratio: 0.8 }]} />),
  example("/blocks-kit", "LinkPreview", "LinkPreview", "LinkPreview", <LinkPreview title="Spring at Northwind Outdoor" description="Three tents, two stoves and the boots everyone asked about." image="/assets/tent.jpg" host="northwind-outdoor.example" />),
  example("/blocks-kit", "BrowserWindow", "PreviewFrame", "BrowserWindow", <BrowserWindow address="northwind-outdoor.example/l/spring"><p style={{ padding: 24 }}>Spring at Northwind Outdoor</p></BrowserWindow>),
  example("/blocks-kit", "BlockOutline", "BlockCanvas", "BlockOutline", <BlockOutline label="On this page" blocks={[{ id: "a", label: "Hero" }, { id: "b", label: "What is on" }]} selected="a" onSelect={() => {}} />),
  example("/blocks-kit", "PreviewFrame", "PreviewFrame", "PreviewFrame", <PreviewFrame html={"<!doctype html><html lang=\"en\"><head><title>Spring</title></head><body><p>The new range is in.</p></body></html>"} title="The email as a reader sees it" device="phone" />),
  example("/layouts-kit", "PaletteItem", "Builder", "PaletteItem", <PaletteItem label="Signature" icon={<Icon name="signature" />} hint="Add a signer’s signature field" onInsert={() => {}} />),
  example("/layouts-kit", "PaletteTiles", "Builder", "PaletteTiles", <PaletteTiles label="Add a block"><PaletteItem variant="tile" label="Heading" icon={<Icon name="heading-1" />} onInsert={() => {}} /><PaletteItem variant="tile" label="Photo" icon={<Icon name="image" />} onInsert={() => {}} /></PaletteTiles>),
  example("/layouts-kit", "OptionList", "Builder", "OptionList", <OptionList label="Assign this field to" name="signer" defaultValue="priya" items={[{ value: "priya", label: "Priya Raman" }, { value: "marcus", label: "Marcus Ellery" }]} />),
  example("/table-kit", "PickAll and PickBox", "Selection", "BulkSelectionProvider", <SelectionProviderExample />),
  example("/table-kit", "A forms list", "ToolbarBand", "ToolbarBand", <ToolbarBand label="Find forms"><SearchInput aria-label="Search forms" placeholder="Search forms" /></ToolbarBand>),
  example("/table-kit", "IdentCell", "RowActions", "RowActions", <RowActions label="Mutual NDA actions" actions={[{ label: "Open document", href: "/documents/nda" }]} />),
  example("/lists-kit", "List", "Skeleton", "SkeletonRows", <SkeletonRows rows={3} />),
  example("/charts-kit", "At a glance", "Figures", "FiguresBand", <FiguresBand label="Customer survey"><Figure name="Responses" value={132} /><Figure name="Completion rate" value="82%" /></FiguresBand>),
  example("/layouts-kit", "SignerTile", "Builder", "SignerTile", <SignerTile name="Priya Raman" detail="p.raman@lumenworks.example" hue="bronze" chosen fields={[{ label: "Signature", icon: <Icon name="signature" /> }, { label: "Date", icon: <Icon name="calendar" /> }]} />),
  example("/layouts-kit", "A renewal order form", "controls", "Card", <Workspace start={<PaletteItem label="Signature" onInsert={() => {}} />} canvas={<Card title="Northwind renewal"><CardBody>The renewal starts on 1 December.</CardBody></Card>} end={<OptionList label="Signer" defaultValue="priya" items={[{ value: "priya", label: "Priya Raman" }]} />} />),
  example("/time-kit", "A support call", "controls", "Card", <Card title="Northwind support call"><CardBody><Transcript defaultCurrent={0}><Utterance at={0} speaker={{ name: "Dana Chen" }}>Could you confirm the delivery date?</Utterance></Transcript></CardBody></Card>),
  example("/files-kit", "Support line, call handover", "controls", "Card", <Card title="Support handover"><CardBody><Attachment name="Handover note.txt" href="data:text/plain,Call%20Dana%20on%20Tuesday" /><ListEditor label="Next steps" defaultValue={["Call Dana on Tuesday"]} /></CardBody></Card>),
  example("/dates-kit", "Schedule a meeting", "feedback", "PageHeader", <form><PageHeader title="Schedule a meeting" /><DateTimeField label="Starts" name="starts" today="2026-11-02" timeZone="Europe/London" defaultValue="2026-11-05T14:00" /><Button type="submit">Save meeting</Button></form>),
  example("/navigation", "A meeting, a signature and the evidence", "controls", "Card", <Card title="Onboarding call"><Tabs label="Meeting views" defaultValue="summary" items={[{ value: "summary", label: "Summary" }, { value: "evidence", label: "Evidence" }]}><TabPanel value="summary">The team agreed a 1 December start.</TabPanel><TabPanel value="evidence">The signed order form confirms the date.</TabPanel></Tabs></Card>),
  example("/controls-kit", "ButtonGroup", "ButtonGroup", "ButtonGroup", <ButtonGroup label="Opportunity actions" size="sm"><Button>Move to Scoping</Button><Button>Add task</Button></ButtonGroup>),
  example("/controls-kit", "SplitButton", "ButtonGroup", "SplitButton", <SplitButton label="Send proposal" onClick={() => console.info("Send proposal")} menu={<MenuItem onSelect={() => console.info("Schedule proposal for Monday")}>Send later</MenuItem>} />),
  example("/controls-kit", "InlineEdit", "InlineEdit", "InlineEdit", <InlineEdit label="Contract amount" kind="number" defaultValue="54000" format={value => new Intl.NumberFormat("en-GB", { style: "currency", currency: "GBP", maximumFractionDigits: 0 }).format(Number(value))} onSave={async value => { console.info("Save contract amount", value); }} />),
  example("/controls-kit", "PinInput", "PinInput", "PinInput", <PinInput label="Invitation code" name="code" length={6} required />),
  example("/controls-kit", "Keypad", "Keypad", "Keypad", <Keypad onKey={() => {}} keyLabel={key => `Send digit ${key}`} />),
  example("/controls-kit", "ViewSwitcher", "ViewSwitcher", "ViewSwitcher", <ViewSwitcher label="Opportunity view" defaultValue="board" views={[{ value: "board", label: "Board", icon: <Icon name="board" /> }, { value: "table", label: "Table", icon: <Icon name="table" /> }]} />),
  example("/conversation-kit", "Thread", "Conversation", "Thread", <Thread label="Marcus Webb's delivery" now="2026-11-02T11:21:00Z" messages={[{ id: "delivery-question", author: { id: "marcus", name: "Marcus Webb", kind: "visitor" }, time: "2026-11-02T11:20:00Z", children: "Will the boots arrive before Friday?" }]} />),
  example("/conversation-kit", "MessageGroup", "Conversation", "MessageGroup", <MessageGroup label="Marcus's delivery instructions"><Message author={{ id: "marcus", name: "Marcus Webb", kind: "visitor" }} time="2026-11-02T11:21:00Z">Please use the side entrance.</Message><Message author={{ id: "marcus", name: "Marcus Webb", kind: "visitor" }} time="2026-11-02T11:21:30Z">The loading bay bell is on the left.</Message></MessageGroup>),
  example("/conversation-kit", "Message", "Conversation", "Message", <Message author={{ id: "priya", name: "Priya Shah", kind: "person" }} own time="2026-11-02T11:22:00Z" status="read">The driver has your delivery instructions.</Message>),
  example("/conversation-kit", "ThreadDivider", "Conversation", "ThreadDivider", <ThreadDivider unread />),
  example("/conversation-kit", "ThreadEvent", "Conversation", "ThreadEvent", <ThreadEvent time="2026-11-02T11:23:00Z">Priya assigned this to Tobias</ThreadEvent>),
  example("/conversation-kit", "Composer", "Composer", "Composer", <Composer name="reply" label="Reply to Marcus" allowNotes replyingAs="Priya Shah" onSubmit={async ({ formData }) => { const response = await fetch("/api/conversations/NW-48177/messages", { method: "POST", body: formData }); if (!response.ok) throw new Error("Could not send the reply. Try again."); }} />),
  example("/views-kit", "Board", "Board", "Board", <Board label="Opportunities" groups={[{ label: "Leads, not opportunities yet", columns: ["booked"] }, { label: "Opportunities", columns: ["qualified", "scoping"] }]} defaultColumns={[{ id: "booked", title: "Discovery booked", ghost: true, items: [{ id: "belle", title: "Belle Epoque Events" }] }, { id: "qualified", title: "Qualified", count: 12, items: [{ id: "pearl", title: "Pearl Textiles", value: 60000 }] }, { id: "scoping", title: "Scoping", items: [] }]} />),
  example("/views-kit", "BoardColumn", "Board", "BoardColumn", <BoardColumn title="Qualified" count={1} stage={1} total="$60,000"><BoardCard title="Pearl Textiles" meta="Prototype audit" /></BoardColumn>),
  example("/views-kit", "BoardCard", "Board", "BoardCard", <BoardCard title="Verde Mobility" lead={<LogoTile name="Verde Mobility" />} meta="Production sprint" value="$67,000" tone="urgent" face={<Person name="Youssef Ali" />} endMeta="19d in stage" />),
  example("/views-kit", "MonthView", "CalendarViews", "MonthView", <MonthView events={[{ id: "review", title: "Design review", start: "2026-10-15T09:00:00Z", end: "2026-10-15T10:00:00Z", kind: { label: "Internal", hue: "teal", icon: <Icon name="home" /> }, titleIcon: <Icon name="lock" /> }, { id: "demo", title: "Vendor demo", start: "2026-10-11T11:00:00Z", end: "2026-10-11T11:30:00Z", kind: { label: "External", hue: "purple", icon: <Icon name="building-2" /> }, icon: <Icon name="bot" />, outcome: "Not admitted", tone: "danger" }]} timeZone="Europe/London" month="2026-10" legendExtra={<><Icon name="bot" />Notetaker will join</>} />),
  example("/pages-kit", "FactsStrip", "FactsStrip", "FactsStrip", <HeadBand composition="record"><FactsStrip items={[{ label: "Status", value: "Ended" }, { label: "Duration", value: "6:14" }, { label: "Line", value: "+44 20 3884 1200", mono: true }]} /></HeadBand>),
  example("/pages-kit", "Prose", "Reading", "Prose", <Prose><h2>Delivery commitments</h2><p>Keep the order reference <code>NW-48177</code> in the handover.</p></Prose>),
  example("/pages-kit", "PdfPages", "PdfPages", "PdfPages", <PdfPages label="Delivery agreement" document={{ id: "delivery-agreement", pages: [{ width: 600, height: 800 }] }} loadPage={() => ({ width: 600, height: 800, render(canvas, scale) { const context = canvas.getContext("2d"); if (!context) throw new Error("Canvas unavailable"); context.scale(scale, scale); context.font = "15px sans-serif"; context.fillText("Delivery agreement, Northwind Outdoor", 48, 72); } })} thumbnails={false} />),
  example("/forms", "ActionForm and SubmitButton", "ActionForm", "SubmitButton", <ActionForm action={async () => ({ ok: true })}><SubmitButton className={buttonClass({ variant: "primary" })} pendingLabel="Sending">Send for signature</SubmitButton></ActionForm>),
  example("/forms", "SearchSelect", "SearchSelect", "SearchSelect", <SearchSelect aria-label="Signer's country" name="country" defaultValue="gb" search><option value="gb">United Kingdom</option><option value="ie">Ireland</option><option value="fr">France</option></SearchSelect>),
  example("/forms", "Layouts from Form", "Form", "Fieldset", <FormFieldset legend="Reminders" hint="Sent to signers who have not finished."><Checkbox label="Remind after three days" name="remind" /></FormFieldset>),
  example("/forms", "Layouts from Form", "Form", "FormGrid", <FormGridLayout><Field label="Name"><Input name="name" /></Field><Field label="Domain" hint="Optional"><Input name="domain" /></Field></FormGridLayout>),
  example("/forms", "Layouts from Form", "Form", "FormSection", <FormSectionBlock title="Signing" description="Who signs, and in what order."><Field label="First signer"><Input name="first" defaultValue="Priya Raman" /></Field></FormSectionBlock>),
  example("/forms", "Layouts from Form", "Form", "FormActions", <FormActionRow><Button>Cancel</Button><Button variant="primary" type="submit">Save</Button></FormActionRow>),
  example("/frame-kit", "Breadcrumbs on their own", "FrameBreadcrumbs", "Breadcrumbs", <CrumbTrail items={[{ label: "Documents", href: "/documents" }, { label: "Lumenworks", href: "/documents?company=lumenworks" }, { label: "Mutual NDA" }]} />),
  example("/navigation", "Rail", "Rail", "Rail", <ProductRail />),
  example("/navigation", "Rail", "ProductRail", "ProductRail", <SuiteProductRail app="corsac" home="/documents" storageKey="showroom:product-rail"
    groups={[{ items: [{ href: "/documents", label: "Documents", icon: "file-text", active: true }, { href: "/documents?kind=template", label: "Templates", icon: "layout-template", active: false }] }]}
    account={{ name: "Dana Whitfield", email: "dana@northwind.example", role: "Admin", signOutAction: "/logout" }}
    bell={placement => <NotificationBell side={placement === "rail" ? "right" : "bottom"} align={placement === "rail" ? "start" : "end"} triggerClassName={placement === "rail" ? "fx-rail-icon-btn" : "fx-menu-btn"}
      feed={{ rows: [{ id: "nda-signed", createdAt: "2026-11-02T11:42:00Z", readAt: null, who: "Priya Raman", doc: "Mutual NDA" }], unread: 1, failed: false, load: () => {}, markRead: ids => console.info("read", ids ?? "all"), clear: ids => console.info("clear", ids ?? "all") }}
      toItem={row => ({ ...row, title: <><b>{row.who}</b> signed {row.doc}</>, label: `${row.who} signed ${row.doc}`, actor: { name: row.who }, icon: <Icon name="signature" />, tone: "success" as const })}
      desktop={{ toNotice: row => ({ title: `${row.who} signed ${row.doc}`, tag: `corsac-${row.id}` }) }} />}
    help={{ about: <p>Your documents and templates.</p>, shortcuts: [], docs: null }} />),
  example("/navigation", "Rail", "ThemeMenu", "ThemeMenu", <ThemeMenuDemo />),
  example("/navigation", "AppSwitcher and LetterMark", "AppSwitcher", "AppSwitcher", <AppSwitcher app="corsac" links={[{ id: "corsac", name: "Corsac Sign", tagline: "Documents and signatures", href: "https://sign.northwind.example", current: true, mark: "Co", color: "#948C82" }, { id: "pampas", name: "Pampas Forms", tagline: "Collection and responses", href: "https://forms.northwind.example", current: false, mark: "Pa", color: "#A4604E" }]} />),
  example("/navigation", "AppSwitcher and LetterMark", "AppSwitcher", "LetterMark", <LetterMark id="pampas" name="Pampas Forms" tagline="Collection and responses" href="https://forms.northwind.example" current={false} mark="Pa" color="#A4604E" />),
  example("/navigation", "AppSwitcher and LetterMark", "Dock", "Dock", <Dock app="corsac" links={[{ id: "corsac", name: "Corsac Sign", tagline: "Documents and signatures", href: "https://sign.northwind.example", originEnvVar: "CORSAC_ORIGIN", subdomain: "sign", current: true, mark: "Co", color: "#948C82" }, { id: "pampas", name: "Pampas Forms", tagline: "Collection and responses", href: "https://forms.northwind.example", originEnvVar: "PAMPAS_ORIGIN", subdomain: "forms", current: false, mark: "Pa", color: "#A4604E" }]} />),
  example("/navigation", "CommandPalette and SuiteKeys", "CommandPalette", "SuiteKeys", <SuiteKeys destinations={[{ label: "Documents", href: "/documents", key: "d" }, { label: "Templates", href: "/templates" }]} navigate={href => window.location.assign(href)} shortcuts={[{ title: "Documents", rows: [{ keys: ["e"], label: "Edit the open document" }] }]} />),
  example("/navigation", "CommandPalette and SuiteKeys", "CommandPalette", "CommandPalette", <CommandPalette navigate={href => window.location.assign(href)} commands={[{ id: "new-document", group: "Actions", label: "New document", icon: <Icon name="file-plus" />, href: "/documents/new" }, { id: "documents", group: "Pages", label: "Documents", href: "/documents" }]} />),
  example("/navigation", "CommandPalette and SuiteKeys", "CommandPalette", "PaletteTrigger", <PaletteTrigger label="Search documents" />),
  example("/navigation", "CommandPalette and SuiteKeys", "CommandPalette", "AssistantTrigger", <AssistantTrigger />),
  example("/navigation", "ShortcutSheet", "CommandPalette", "ShortcutSheet", <Dialog><DialogTrigger className={buttonClass()}>Keyboard shortcuts</DialogTrigger><ShortcutSheet sections={[{ title: "Documents", rows: [{ keys: ["e"], label: "Edit the open document" }, { keys: ["g", "d"], label: "Go to documents", sequence: true }] }]} /></Dialog>),
  example("/navigation", "Highlight", "Highlight", "Highlight", <Highlight text="Mutual NDA, Lumenworks" query="mnda" />),
  example("/navigation", "Behaviour islands", "Tabs", "AccordionBehaviour", <ServerAccordion />),
  example("/feedback-kit", "Skeleton and Loading", "Skeleton", "Skeleton", <Skeleton width={160} height={12} />),
  example("/feedback-kit", "Skeleton and Loading", "Skeleton", "Loading", <Loading label="Loading documents"><SkeletonText lines={2} /></Loading>),
  example("/feedback-kit", "Skeleton and Loading", "Fox", "WaitingFox", <WaitingFox />),
  example("/feedback-kit", "Skeleton and Loading", "Skeleton", "SkeletonText", <SkeletonText lines={3} />),
  example("/feedback-kit", "Page skeletons", "Skeleton", "SkeletonHeader", <SkeletonHeader actions={1} />),
  example("/feedback-kit", "Page skeletons", "Skeleton", "SkeletonFilterBar", <SkeletonFilterBar fields={2} />),
  example("/feedback-kit", "Page skeletons", "Skeleton", "SkeletonTable", <SkeletonTable rows={3} columns={3} />),
  example("/feedback-kit", "Page skeletons", "Skeleton", "SkeletonTiles", <SkeletonTiles count={3} />),
  example("/feedback-kit", "Page skeletons", "Skeleton", "SkeletonCard", <SkeletonCard lines={2} />),
  example("/feedback-kit", "Page skeletons", "Skeleton", "SkeletonBoard", <SkeletonBoard columns={3} cards={2} />),
  example("/feedback-kit", "NotificationPanel", "Notifications", "NotificationPanel", <NotificationPanel onOpen={item => window.location.assign(`/documents/${item.id}`)} onMarkRead={ids => console.info("read", ids)} items={[{ id: "nda-signed", createdAt: "2026-11-02T11:42:00Z", readAt: null, title: <><b>Priya Raman</b> signed Mutual NDA</>, label: "Priya Raman signed Mutual NDA", actor: { name: "Priya Raman" }, icon: <Icon name="signature" />, tone: "success", context: "Lumenworks" }]} />),
  example("/feedback-kit", "NotificationPanel", "Notifications", "NotificationBadge", <IconButton aria-label="Notifications, 3 unread" style={{ position: "relative" }}><BellIcon /><NotificationBadge count={3} /></IconButton>),
  example("/feedback-kit", "NotificationPanel", "Notifications", "BellIcon", <BellIcon size={16} />),
  example("/feedback-kit", "NotificationBell", "Notifications", "NotificationBell", <NotificationBell feed={{ list: "notifications.json", rows: body => (body as { data: { id: string; createdAt: string; readAt: string | null; who: string; doc: string }[] }).data }} toItem={row => ({ ...row, title: <><b>{row.who}</b> signed {row.doc}</>, label: `${row.who} signed ${row.doc}`, actor: { name: row.who }, icon: <Icon name="signature" />, tone: "success" as const })} onOpen={item => window.location.assign(`/documents/${item.id}`)} triggerClassName="fx-btn fx-btn-ghost fx-btn-icon" emptyHint="Signatures, declines and completed documents land here." />),
  example("/feedback-kit", "NotificationPanel", "Notifications", "NotificationSettingsDialog", <NotificationSettingsDialog open onOpenChange={open => console.info("open", open)} email={{ load: () => {}, change: change => console.info("email", change), setInbox: (topic, on) => console.info("inbox", topic, on), setDigest: value => console.info("digest", value), pauseAll: () => console.info("pause all"), preferences: { mail: true, digest: { value: "daily", options: [{ value: "daily", label: "Every day" }, { value: "weekdays", label: "Weekdays only" }, { value: "off", label: "Off" }] }, topics: [{ id: "mention", label: "Mentions", hint: "Someone @mentions you.", email: "now", offers: ["now", "digest", "off"], own: false, inbox: true }, { id: "reply", label: "Replies", hint: "A reply in a thread you are in.", email: "digest", offers: ["now", "digest", "off"], own: true, inbox: true }, { id: "signed", label: "Signatures", hint: "A recipient signs or declines.", email: "off", offers: ["now", "off"], own: true, inbox: false }] } }} />),
  example("/instruments-kit", "Fox and FoxRun", "Fox", "Fox", <Fox moment="welcome" />),
  example("/instruments-kit", "Fox and FoxRun", "FoxRun", "FoxRun", <FoxRun />),
  example("/instruments-kit", "MachineLine", "MachineLine", "MachineIcon", <MachineIcon />),
  example("/time-kit", "Time axis", "Now", "AxisView", <AxisView label="Renewal dates" span={{ start: 1793491200000, end: 1796083200000 }} now={1793664000000} nowLabel="Now" lanes={[{ id: "nda", name: "Mutual NDA", marks: [{ at: 1794787200000, label: "Renewal" }] }]} settled={[]} />),
  example("/time-kit", "Time axis", "TimeAxisSettled", "SettledTimeAxis", <SettledTimeAxis label="Renewal dates" span={{ start: 1793491200000, end: 1796083200000 }} now={1793664000000} nowLabel="Now" lanes={[{ id: "nda", name: "Mutual NDA", marks: [{ at: 1794787200000, label: "Renewal" }, { at: 1794873600000, label: "Notice period ends" }] }]} />),
  example("/table-kit", "TableScroller and OpenRow", "Selection", "TableScroller", <MutualNdaRows />),
  example("/table-kit", "TableScroller and OpenRow", "Selection", "OpenRow", <table className="fx-table"><tbody><OpenRow href="#/table-kit"><td><a href="#/table-kit">Order form, Northwind</a></td><td>Awaiting Marcus</td></OpenRow></tbody></table>),
  example("/table-kit", "ActivityLog", "ActivityLog", "ActivityLog", <ActivityLog caption="Activity log" timeZone="Europe/London" entries={[{ id: "e1", at: "2026-11-02T10:15:00Z", who: { name: "Priya Raman" }, what: "Moved to Proposal", detail: "Northwind renewal" }, { id: "e2", at: "2026-11-02T09:40:00Z", who: { name: "Contract agent", kind: "agent" }, what: "Sent for signature", detail: "Mutual NDA" }, { id: "e3", at: "2026-11-02T02:00:00Z", who: { name: "Fennec", kind: "machine" }, what: "Archived 12 stale leads" }]} pagination={<Pagination from={1} to={3} total={48} prevHref={null} nextHref="?after=e3" />} />),
  example("/table-kit", "ActivityLog", "ActivityTimeline", "ActivityTimeline", <ActivityTimeline timeZone="Europe/London" entries={[{ id: "e1", at: "2026-11-02T10:15:00Z", who: { name: "Priya Raman" }, what: "Moved to Proposal", detail: "Northwind renewal", details: "stage: Qualified to Proposal" }, { id: "e2", at: "2026-11-02T09:40:00Z", who: { name: "Contract agent", kind: "agent" }, what: "Sent for signature", detail: "Mutual NDA" }]} />),
  example("/table-kit", "ApiKeysPanel", "ApiKeysPanel", "ApiKeysPanel", <ApiKeysPanel caption="API keys" scopes expiry revoke={async () => ({ ok: true })} empty={{ title: "No keys yet", hint: "Create one below to call the API." }} keys={[{ id: "k1", label: "Zapier", sub: "For Priya Raman", scope: "Read-only", createdAt: "2026-11-02T10:15:00Z", lastUsedAt: "2026-11-14T08:00:00Z", expiresAt: "2027-02-01T00:00:00Z" }, { id: "k2", label: "Reporting script", scope: "Full access", createdAt: "2026-08-02T10:15:00Z", lastUsedAt: null, expiresAt: "2026-11-01T00:00:00Z" }]} />),
  example("/table-kit", "ApiKeysPanel", "ApiKeyForm", "ApiKeyForm", <ApiKeyForm action={async () => ({ ok: true, secret: "fx_live_0123456789abcdef0123456789abcdef" })} labelPlaceholder="Zapier" labelHint="What this key is for." scopes={[{ value: "read", label: "Read-only (GET requests)" }, { value: "full", label: "Full access" }]} />),
  example("/table-kit", "ApiKeysPanel", "ApiKeyForm", "SecretForm", <SecretForm action={async () => ({ ok: true, secret: "fx_live_0123456789abcdef0123456789abcdef" })} submit="Make an agent key" pending="Making…" created="Agent key made."><p>The product's own fields.</p></SecretForm>),
  example("/table-kit", "WebhooksPanel", "WebhooksPanel", "WebhooksPanel", <WebhooksPanel caption="Webhook endpoints" setEnabled={async () => ({ ok: true })} rotate={async () => ({ secret: "whsec_0123456789abcdef0123456789abcdef" })} remove={async () => ({ ok: true })} empty={{ title: "No endpoints yet" }} endpoints={[{ id: "w1", url: "https://example.com/hooks/corsac", events: "Document completed, Document sent", enabled: true, createdAt: "2026-11-02T10:15:00Z", href: "#endpoint" }, { id: "w2", url: "https://hooks.example.org/in", events: "Signer signed", enabled: false, createdAt: "2026-10-12T10:15:00Z" }]} />),
  example("/table-kit", "WebhooksPanel", "WebhookActions", "WebhookActions", <WebhookActions id="w1" name="https://example.com/hooks/corsac" enabled setEnabled={async () => ({ ok: true })} rotate={async () => ({ secret: "whsec_0123456789abcdef0123456789abcdef" })} remove={async () => ({ ok: true })} />),
  example("/table-kit", "WebhooksPanel", "WebhookForm", "WebhookForm", <WebhookForm action={async () => ({ ok: true, secret: "whsec_0123456789abcdef0123456789abcdef" })} urlPlaceholder="https://example.com/hooks/corsac" urlHint="Public https endpoints only." events={[{ value: "document.sent", label: "Document sent" }, { value: "document.completed", label: "Document completed" }, { value: "recipient.signed", label: "Signer signed" }]} defaultEvents={["document.completed"]} />),
  example("/table-kit", "ViewSwitch", "ViewSwitch", "ViewSwitch", <ViewFrame storageKey="den-showroom-calls-view"><ViewSwitch /><ViewPane view="table"><p>The call log as a table.</p></ViewPane><ViewPane view="timeline"><p>The call log as a timeline.</p></ViewPane></ViewFrame>),
  example("/table-kit", "ViewSwitch", "ViewSwitch", "ViewFrame", <ViewFrame storageKey="den-showroom-calls-view" defaultView="table"><ViewSwitch /><ViewPane view="table"><p>The call log as a table.</p></ViewPane><ViewPane view="timeline"><p>The call log as a timeline.</p></ViewPane></ViewFrame>),
  example("/table-kit", "ViewSwitch", "ViewSwitch", "ViewPane", <ViewFrame storageKey="den-showroom-calls-view"><ViewPane view="timeline"><p>Drawn while Timeline is the chosen view.</p></ViewPane></ViewFrame>),
  example("/table-kit", "Count on the band", "ToolbarBand", "Count", <ToolbarBand label="Documents"><span>Awaiting signature <BandCount>4</BandCount></span></ToolbarBand>),
  example("/choosing-kit", "Picker", "Picker", "Picker", <Picker aria-label="Priority" value="high" onValueChange={() => {}} options={[{ value: "low", label: "Low" }, { value: "high", label: "High", hint: "Next" }, { value: "locked", label: "Locked", disabled: true, disabledReason: "Needs a lead" }]} />),
  example("/choosing-kit", "ChoosingList", "Combobox", "ChoosingList", <SignerChoices />),
  example("/choosing-kit", "FilterPicker", "Filter", "FilterPicker", <FilterPicker label="Status" anyLabel="Any status" options={[{ value: "awaiting", label: "Awaiting signature" }, { value: "signed", label: "Signed" }]} />),
  example("/charts-kit", "HeatGrid", "ChartFrame", "HeatSurface", <HeatSurface><svg width={120} height={40} role="img" aria-label="Replies on Monday: 8"><g data-heat-cell><rect width={120} height={40} fill="var(--fx-sequential-4, var(--fx-accent))" /><text x={60} y={25} textAnchor="middle">8</text></g></svg></HeatSurface>),
  example("/layouts-kit", "PaneHandle", "PaneHandle", "PaneHandle", <NotesPane />),
  example("/conversation-kit", "ThreadViewport", "Composer", "ThreadViewport", <ThreadViewport label="Conversation with Marcus Webb"><Thread label="Marcus Webb's delivery" now="2026-11-02T11:21:00Z" messages={[{ id: "delivery-question", author: { id: "marcus", name: "Marcus Webb", kind: "visitor" }, time: "2026-11-02T11:20:00Z", children: "Will the boots arrive before Friday?" }]} /></ThreadViewport>),
  example("/conversation-kit", "SubmitChordHint", "submit-chord", "SubmitChordHint", <Button variant="primary" type="submit" aria-keyshortcuts="Meta+Enter Control+Enter">Send <SubmitChordHint className="fx-kbd" /></Button>),
  example("/pages-kit", "SignInScreen", "SignInScreen", "SignInScreen", <SignInScreen brand={<img src="/brand/lockup-on-light.svg" alt="Corsac Sign" height={28} />} form={{ action: "/api/auth/password", next: "/documents" }} sso={{ href: "/api/auth/codefox", label: "Continue with Codefox" }} />),
  example("/pages-kit", "SignInScreen", "ScreenField", "ScreenField", <form className="fx-card fx-screen-card" method="post" action="/api/auth/setup"><ScreenField label="Password" hint="At least 12 characters." name="password" type="password" minLength={12} autoComplete="new-password" /><ScreenField label="Repeat password" match="password" type="password" autoComplete="new-password" /><ScreenSubmit pendingLabel="Creating the admin…">Create admin</ScreenSubmit></form>),
  example("/pages-kit", "SignInScreen", "ScreenField", "ScreenCheck", <form className="fx-card fx-screen-card" method="post" action="/api/terms/accept"><ScreenCheck name="accept" label="I agree to the terms and privacy notice." missing="Tick the box to agree before you go in." /><ScreenSubmit pendingLabel="Setting up your workspace…">Agree and continue</ScreenSubmit></form>),
  example("/pages-kit", "SignInScreen", "ScreenField", "ScreenSubmit", <form method="post" action="/api/auth/forgot-password"><ScreenSubmit pendingLabel="Sending the link…">Send reset link</ScreenSubmit><ScreenSubmit variant="secondary" name="choice" value="later" pendingLabel="Saving…">Remind me later</ScreenSubmit></form>),
  example("/pages-kit", "PhoneSign", "PhoneSign", "PhoneSign", <PhoneSign code="7K2-9QF" resolveUrl="/api/handoff/resolve" deliverUrl="/api/handoff/deliver" classes={{}} />),
  example("/marks-kit", "MenuTrigger", "Popover", "MenuTrigger", <Menu><MenuTrigger asChild><Button>Actions</Button></MenuTrigger><MenuContent><MenuItem>Rename</MenuItem><MenuItem>Duplicate</MenuItem></MenuContent></Menu>),
  example("/actions-kit", "BugReportButton and BugReportDialog", "BugReportDialog", "BugReportButton", <BugReportButton route="/documents/mutual-nda" />),
  example("/actions-kit", "BugReportButton and BugReportDialog", "BugReportDialog", "BugReportDialog", <ReportFromHere />),
  example("/forms", "Input", "controls", "Input", <ControlsInput aria-label="Document name" defaultValue="Mutual NDA" />),
  example("/forms", "Textarea", "controls", "Textarea", <ControlsTextarea aria-label="Signing instructions" />),
  example("/forms", "Field", "controls", "Field", <ControlsField label="Signer's email" hint="The signing link goes here."><ControlsInput type="email" name="email" /></ControlsField>),
  example("/files-kit", "CodeText", "copy", "SecretReveal", <SecretReveal secret="cs_live_0123456789abcdef" note="This key signs requests from your CRM." />),
  example("/lists-kit", "CardHeader", "controls", "CardHeader", <Card><ControlsCardHeader title="Signers" count={2} ruled /><ControlsCardBody>Priya Raman, Marcus Ellery</ControlsCardBody></Card>),
  example("/lists-kit", "CardBody", "controls", "CardBody", <Card><ControlsCardBody size="sm">Two signers, one waiting.</ControlsCardBody></Card>),
  example("/lists-kit", "CardFooter", "controls", "CardFooter", <Card><ControlsCardBody>Ready to send.</ControlsCardBody><ControlsCardFooter actions={<Button variant="primary">Send</Button>}>Both signers are set.</ControlsCardFooter></Card>),
  example("/lists-kit", "CardSep and SubHead", "controls", "CardSep", <Card><ControlsCardBody>Signers</ControlsCardBody><ControlsCardSep /><ControlsCardBody>Fields</ControlsCardBody></Card>),
  example("/lists-kit", "CardSep and SubHead", "controls", "SubHead", <Card><ControlsCardBody><ControlsSubHead>Signers</ControlsSubHead>Priya Raman</ControlsCardBody></Card>),
  example("/long-kit", "Virtual List", "List", "List", <List label="Northwind inbox" roving virtual>{Array.from({ length: 10_000 }, (_, i) => <ListItem key={i} title={`Conversation ${i + 1}`} sub="Where is my order?" href={`/conversations/${i + 1}`} />)}</List>),
  example("/long-kit", "Virtual Transcript", "Transcript", "Transcript", <Transcript aria-label="Pilot review" virtual follow defaultCurrent={0}>{Array.from({ length: 1_200 }, (_, i) => <Utterance key={i} at={i * 3} speaker={{ name: i % 2 ? "Priya Raman" : "Dana Whitfield" }}>We can begin onboarding on Monday.</Utterance>)}</Transcript>),
  example("/long-kit", "Virtual Thread", "Conversation", "Thread", <Thread label="Marcus Webb, since August" virtual messages={Array.from({ length: 2_000 }, (_, i) => ({ id: `m${i}`, author: { id: "marcus", name: "Marcus Webb", kind: "visitor" as const }, time: 1785571200000 + i * 60_000, children: "Has the courier collected the parcel yet?" }))} style={{ maxHeight: 480 }} />),
  example("/writing-kit", "EditorToolbar", "Editor", "EditorToolbar", <EditorToolbar label="Template formatting" commands={tiptapCommands(editor)} tools={["bold", "italic", "underline", "|", "bulletList", "orderedList", "|", "link"]} />),
  example("/writing-kit", "VersionDiff", "VersionDiff", "VersionDiff", <VersionDiff before={"Payment is due within 30 days.\n\nThis agreement ends after two years."} after={"Payment is due within 14 days of invoice.\n\nThis agreement ends after two years."} beforeLabel="Version 4" afterLabel="Version 5" view="split" />),
  // journeys: start
  example("/flow-kit", "FlowPath", "FlowPath", "FlowPath", <FlowPath label="Onboarding series" nodes={[{ id: "welcome", icon: "mail", title: "Send the welcome" }, { id: "wait", icon: "hourglass", title: "Wait 2 days" }, { id: "clicked", icon: "split", title: "If they clicked", lanes: [{ id: "yes", label: "Clicked", nodes: [] }, { id: "no", label: "No click recorded", nodes: [{ id: "reminder", icon: "mail", title: "Send a reminder" }] }] }]} onSelect={() => {}} />),
  example("/flow-kit", "FlowPath", "FlowPath", "FlowCap", <FlowCap icon="zap" markTone="ink" kicker="Starts when" title="Someone subscribes" badge="412 since 2 Oct" onSelect={() => {}} />),
  // journeys: end
  // social: start
  // social: end
  // feedback: start
  example("/scores-kit", "ScoreScale", "ScoreScale", "ScoreScale", <ScoreScale name="score" legend="How likely are you to recommend Northwind Outdoor?" min={0} max={10} defaultValue={9} lowLabel="Not at all likely" highLabel="Extremely likely" hint="0 means not at all likely; 10 means extremely likely." required />),
  // feedback: end
  // design: start
  example("/brief-kit", "NextOutCard", "NextOut", "NextOutCard", <NextOutCard title="Bay of the week: the trade counter" at="2026-12-03T09:00:00Z" now="2026-12-03T08:20:01Z" meta="Today, 09:00" href="/posts/1" />),
  example("/brief-kit", "LinkSentence", "LinkSentence", "LinkSentence", <LinkSentence parts={[{ href: "/", count: 7, words: "things wait for you" }, ". Send this to ", { name: "Who gets it", words: "everyone on Newsletter", picker: (close) => <Button onClick={close}>Everyone on Newsletter</Button> }, "."]} />),
  example("/brief-kit", "FirstThing", "FirstThing", "FirstThing", <FirstThing heading="1 thing needs you" item={{ id: "reminder", who: { name: "Priya Nand" }, title: "Send the open day reminder", meta: "this morning", action: { label: "Send to 186 people" }, others: [{ label: "Send me a test" }] }} />),
  example("/marks-kit", "People and places", "PeoplePlaces", "PeoplePlaces", <PeoplePlaces people={[{ name: "Priya Nand" }, { name: "Nina Hale" }]} goal={6} said="are coming" />),
  example("/time-kit", "Jobs on one axis", "JobTimeline", "JobTimeline", <JobTimeline label="Jobs" today="2026-12-22" jobs={[{ id: "tessaly", name: "Tessaly Clinics", start: "2026-11-09", end: "2027-01-22", done: 0.4, late: true }]} />),
  example("/brief-kit", "ReviewQueue", "ReviewQueue", "ReviewQueue", <ReviewQueue label="Waiting for you" items={[{ id: "a", title: "Holiday hours", line: "The last day to order, and when we are back.", meta: "Email · Mon 7 Dec, 15:00" }]} onOpen={() => {}} />),
  example("/brief-kit", "ReviewPanel", "ReviewQueue", "ReviewPanel", <ReviewPanel heading="Waiting for you" position={{ index: 1, total: 3 }} progress={0.25} onClose={() => {}} onRelease={() => {}} onSendBack={() => {}}><p>Holiday hours</p></ReviewPanel>),
  example("/moments-kit", "Story card", "StoryCard", "StoryCard", <StoryCard kicker="The November newsletter, sent 26 Nov" headline="One in three opened it, and the winter checks took most of the clicks." people={{ clicked: 3, opened: 14, notYet: 36 }} chips={[{ value: 9, label: "clicks in all" }]} steps={[{ value: 59, label: "sent" }, { value: 53, label: "delivered" }, { value: 17, label: "opened" }, { value: 3, label: "clicked" }]} />),
  example("/moments-kit", "Against usual", "AgainstUsual", "AgainstUsual", <AgainstUsual title="Against your usual" aside="Your last four sends" rows={[{ label: "Opened", note: "Lower than your usual 55%", tone: "worse", value: 32, usual: 55, max: 100, valueLabel: "32%", usualLabel: "55%" }]} />),
  example("/moments-kit", "Week grid", "WeekGrid", "WeekGrid", <WeekGrid label="Week of 30 November" now="2026-12-03T08:20:00Z" timeZone="UTC" live={false} style={{ height: 480 }} days={["2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04", "2026-12-05", "2026-12-06"].map(date => ({ date }))} items={[{ id: "a", date: "2026-12-03", minute: 540, content: <WeekCard waiting meta="Waiting, 09:00" title="Bay of the week: the trade counter" href="#/moments-kit" /> }]} />),
  example("/moments-kit", "Week card", "WeekGrid", "WeekCard", <WeekCard meta="10:00" title="Last week for a free winter check" href="#/moments-kit" />),
  example("/moments-kit", "Live feed", "LiveFeed", "LiveFeed", <LiveFeed line="people moving through" entries={[{ id: "1", at: "08:19", who: "Nina Hale", what: "opened Email 1" }, { id: "2", at: "08:16", who: "Vic Royce", what: "joined, got Email 1" }]} />),
  // design: end
  // listening: start
  // listening: end
  // studio: start
  example("/instruments-kit", "Proposal", "Proposal", "Proposal", <Proposal label="From the studio" meta="288 / 300" diff={{ before: "Twelve days of racking tips start Monday: one check a day, from the label on every beam to the bolts in the floor.", after: "Twelve days of racking tips start Monday: one check a day." }} onUse={() => {}} onKeep={() => {}} />),
  // studio: end
  // blog: start
  example("/blocks-kit", "SearchPreview", "SearchPreview", "SearchPreview", <SearchPreview siteName="Northwind Outdoor" url="https://journal.northwind-outdoor.example/pitching-in-the-wind" title="How to pitch a tent in the wind" description="Which way to face the door, how deep the pegs go and the two guy lines that matter, from a weekend on the coast." />),
  // blog: end
  // paid: start
  // paid: end
  // small-wins: start
  example("/files-kit", "QrCode", "QrCode", "QrCode", <QrCode modules={openDayModules()} label="QR code for l.example.com/open-day" size={160} />),
  // small-wins: end
];

/** A section's live specimen drawn from its typed example, so the specimen and the copyable code cannot disagree. */
export function Preview({ of }: { of: string }) {
  return <>{EXAMPLES.find(example => example.key === of)?.preview}</>;
}
