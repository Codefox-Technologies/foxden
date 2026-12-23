import { useState } from 'react';
import { Button, Card, Chip, Select } from '@brand/react/controls';
import { CodeBlock } from '@brand/react/CodeBlock';
import { Table, THead, TBody, Tr, Th, Td } from '@brand/react/Table';
import { Face, Tag } from '@brand/react/Marks';
import { BackgroundStatus } from '@brand/react/BackgroundWork';
import { Alert, Banner, Progress } from '@brand/react/Notice';
import { Figure } from '@brand/react/Figures';
import { FactsStrip } from '@brand/react/FactsStrip';
import { Tabs, TabPanel } from '@brand/react/Tabs';
import { Segmented } from '@brand/react/Filter';
import { Combobox } from '@brand/react/Combobox';
import { Field } from '@brand/react/Form';
import { Input } from '@brand/react/inputs';
import { ScopeLine, TopBar } from '@brand/react/Frame';
import { Avatar, Person } from '@brand/react/Avatar';
import { Menu, MenuButton, MenuContent, MenuItem, MenuRadioGroup, MenuRadioItem } from '@brand/react/Popover';
import { CardBody, CardSep } from '@brand/react/Card';
import { NowTag } from '@brand/react/Now';
import { DateInput } from '@brand/react/DateField';
import { ButtonGroup, SplitButton } from '@brand/react/ButtonGroup';
import { Message } from '@brand/react/Conversation';
import { BoardCard } from '@brand/react/Board';
import { Icon } from '@brand/react/icons';
import { Kbd } from '@brand/react/Kbd';
import { Link } from '@brand/react/Link';
import { EditorToolbar, type EditorCommands } from '@brand/react/Editor';
import { VersionDiff } from '@brand/react/VersionDiff';
import { ImageGrid } from '@brand/react/ImageGrid';
import { LinkPreview } from '@brand/react/LinkPreview';
// Release 2 areas' components, each between its own two lines, here and at the end of Guidance.
// journeys: start
import { FlowPath } from '@brand/react/FlowPath';
// journeys: end
// social: start
// social: end
// feedback: start
import { ScoreScale } from '@brand/react/ScoreScale';
import { StoryCard } from '@brand/react/StoryCard';
import { LinkSentence } from '@brand/react/LinkSentence';
// feedback: end
// The next round's areas, the same way.
// listening: start
// listening: end
// studio: start
import { Proposal } from '@brand/react/Proposal';
// studio: end
// blog: start
import { SearchPreview } from '@brand/react/SearchPreview';
// blog: end
// paid: start
// paid: end
// Round A: the small wins' QrCode.
// small-wins: start
import { QrCode } from '@brand/react/QrCode';
import { QR_SAMPLE } from './pages/files-kit';
// small-wins: end
import propsData from './generated/props.json';
import keyboardData from './generated/keyboard.json';
import examples from './generated/examples.json';
import { usePathname } from './stubs/next-navigation';
import type { ReactNode } from 'react';

export const sectionId = (title: string) => title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
export const componentId = (key: string) => `api-${sectionId(key)}`;
export const componentHref = (page: string, key: string) => `#${page}?section=${componentId(key)}`;
export const componentNames = (page: string) => examples.filter(e => e.page === page).map(e => e.name);

type PropRow = { name: string; type: string; required: boolean; default: string | null; comment: string; native: boolean; deprecated?: string };
type ComponentInfo = { component: string; module: string; comment: string; deprecated?: string; props: (PropRow | { nativeRef: number })[] };
const components = propsData.components as Record<string, ComponentInfo>;

/** A `@deprecated` JSDoc tag in the source, drawn where the API is read. Gold, because moving off it needs doing. */
function Deprecated() {
  return <Chip tone="warning" size="sm">Deprecated</Chip>;
}

/** Complete native attributes stay available without obscuring the component's own contract. */
export function PropsTable({ component, name }: { component: string; name?: string }) {
  const info = components[component];
  const [native, setNative] = useState(false);
  if (!info) return <p role="alert">No generated props found for {component}.</p>;
  const rows: PropRow[] = info.props.map(row => 'nativeRef' in row ? propsData.native[row.nativeRef]! : row);
  const nativeCount = rows.filter(row => row.native).length;
  const shown = rows.filter(row => !row.native || native);
  return <div className="sr-props">
    {nativeCount > 0 && <label className="sr-native-toggle"><input type="checkbox" checked={native} onChange={event => setNative(event.target.checked)} /> Include {nativeCount} native attributes and events</label>}
    {shown.length ? <Table caption={`${name ?? info.component} props`} density="compact" stack layout="fixed">
      <THead><Tr><Th>Prop</Th><Th>Type</Th><Th>Default</Th><Th>Description</Th></Tr></THead>
      <TBody>{shown.map(row => <Tr key={row.name}>
        <Td><code>{row.name}</code>{row.required && <span className="sr-prop-required">Required</span>}{row.deprecated !== undefined && <> <Deprecated /></>}</Td>
        <Td><code className="sr-prop-type">{row.type}</code></Td>
        <Td><code>{row.default ?? 'Not set'}</code></Td>
        <Td>{row.comment || (row.native ? 'Native attribute. Passed to the underlying element.' : 'No JSDoc description in source.')}{row.deprecated && <> {row.deprecated}</>}</Td>
      </Tr>)}</TBody>
    </Table> : <p className="fx-hint">No component-specific props. Native attributes are listed above where supported.</p>}
  </div>;
}

type KeyboardInfo = { source: { fn: string; module: string }[]; apg: { name: string; href: string } | null; native?: string; notes?: string[]; keys: { keys: string[][]; does: string }[] };
const keyboard = keyboardData as Record<string, KeyboardInfo>;

/** Keys Kbd draws as marks; the rest are named on the cap in words. */
const MARKED = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Enter', 'Escape', 'Space', 'Shift', 'Alt']);
const SPOKEN: Record<string, string> = { PageUp: 'Page Up', PageDown: 'Page Down' };

/** One chord as key caps; `Letter` is any printable character, so it is said in words. */
function Chord({ keys }: { keys: string[] }) {
  if (keys[0] === 'Letter') return <span>A letter</span>;
  return <span className="sr-chord">{keys.map(key => MARKED.has(key) ? <Kbd key={key} keys={[key]} /> : <Kbd key={key}>{SPOKEN[key] ?? key}</Kbd>)}</span>;
}

/** The keyboard as the headless key function answers it (scripts/extract-keyboard.mjs), never typed by hand. */
export function KeyboardTable({ component, name = propsData.components[component as keyof typeof propsData.components]?.component ?? component }: { component: string; name?: string }) {
  const info = keyboard[component];
  if (!info) return null;
  return <div className="sr-props">
    {info.keys.length > 0 && <Table caption={`${name} keyboard`} density="compact" stack layout="fixed">
      <THead><Tr><Th width={200}>Key</Th><Th>What it does</Th></Tr></THead>
      <TBody>{info.keys.map(row => <Tr key={row.does}>
        <Td>{row.keys.map((chord, i) => <span key={chord.join('+')}>{i > 0 && ' or '}<Chord keys={chord} /></span>)}</Td>
        <Td>{row.does}.</Td>
      </Tr>)}</TBody>
    </Table>}
    {[info.native, ...(info.notes ?? [])].filter(Boolean).map(note => <p key={note} className="fx-hint">{note}</p>)}
    <p className="fx-hint">
      {info.source.length > 0 && <>Generated from {info.source.map((source, i) => <span key={source.fn}>{i > 0 && ' and '}<code>{source.fn}</code> in <code>{source.module}</code></span>)}. </>}
      {info.apg ? <>Follows the <Link href={info.apg.href} external>WAI-ARIA APG {info.apg.name} pattern</Link>.</> : 'No WAI-ARIA APG pattern covers it.'}
    </p>
  </div>;
}

/** Copyable source in the library's own CodeBlock, so the documentation wears what it documents. */
export function Usage({ code, label = 'Usage' }: { code: string; label?: string }) {
  return <CodeBlock className="sr-usage" code={code} label={label} language="TSX" />;
}

function Comparison({ good, bad, why, avoid }: { good: ReactNode; bad: ReactNode; why: string; avoid: string }) {
  return <div className="sr-do-dont">
    <div className="sr-specimen"><h4>Do</h4><div className="sr-example-body">{good}</div><p>{why}</p></div>
    <div className="sr-specimen"><h4>Don't</h4><div className="sr-example-body">{bad}</div><p>{avoid}</p></div>
  </div>;
}

/** A still engine for the guidance pictures: bold is on at the selection. */
const stillCommands: EditorCommands = { isActive: command => command === 'bold', can: () => true, run: () => {} };

export function Guidance({ component }: { component: string }) {
  if (component === 'Chip' || component === 'Tag') return <Comparison
    good={<div className="sr-row"><Chip tone="success" icon={<Icon name="check" />}>Signed</Chip><Tag hue="blue">Legal</Tag></div>}
    bad={<Chip tone="danger">Legal</Chip>}
    why="Use a Chip for status and a square-marked Tag for a category; keep their words visible."
    avoid="Red means act now, so it cannot label an ordinary category." />;
  if (component === 'Alert' || component === 'Banner') return <Comparison
    good={<Alert tone="warning" title="Signature needed">Complete the two marked fields.</Alert>}
    bad={<Banner tone="danger">Welcome back to your documents.</Banner>}
    why="Keep local guidance beside the task; reserve a Banner for a notice affecting the whole page."
    avoid="A greeting is not an urgent problem and should not claim the danger colour." />;
  if (component === 'selection') return <Comparison
    good={<div className="sr-marker-example fx-current">Mutual NDA</div>}
    bad={<div className="sr-marker-example sr-wrong-marker">Mutual NDA</div>}
    why="The 3px accent bar at the leading edge means here; keyboard focus keeps its own ring."
    avoid="An ink edge cannot mark selection: ink is for text, figures and now." />;
  if (component === 'Combobox' || component === 'Select') return <Comparison
    good={<Combobox label="Find a signer" options={[{ value: 'priya', label: 'Priya Raman' }]} />}
    bad={<Select aria-label="Filter documents"><option>All documents</option><option>Signed documents</option></Select>}
    why="Use Combobox to search records and Select for a form field with known choices."
    avoid="A list filter belongs in FilterMenu; a native select hides the active facets." />;
  if (component === 'Tabs' || component === 'Segmented') return <Comparison
    good={<Tabs label="Record views" items={[{ value: 'summary', label: 'Summary' }]}><TabPanel value="summary">Ready to send.</TabPanel></Tabs>}
    bad={<Segmented label="Record content" options={[{ value: 'summary', label: 'Summary' }, { value: 'audit', label: 'Audit trail' }]} />}
    why="Tabs connects each record view to its panel; Segmented is for a small set of choices."
    avoid="Do not substitute Segmented for tab panels and lose the tablist and tabpanel relationship." />;
  if (component === 'Button') return <Comparison
    good={<div className="sr-row"><Button>Cancel</Button><Button variant="primary">Send</Button></div>}
    bad={<div className="sr-row"><Button variant="primary">Cancel</Button><Button variant="primary">Send</Button></div>}
    why="Give the task one primary action; secondary and ghost actions stay quieter."
    avoid="Two filled actions compete for the same meaning; danger is only for destructive actions." />;
  // One comparison for every family, each from a written rule: the canon, the
  // library's build rules, a component's own contract or AGENTS.md.
  if (component === 'Field') return <Comparison
    good={<Field label="Work email" hint="We send the signing link here."><Input type="email" name="email" /></Field>}
    bad={<div><Field label="Work email"><Input type="email" name="email-loose" /></Field><p className="fx-hint">We send the signing link here.</p></div>}
    why="The hint sits between the label and the control, the error below it, and Field reads both to the control as its description."
    avoid="A loose line under the control is out of the field's order and is never read with it." />;
  if (component === 'Face') return <Comparison
    good={<div className="sr-row"><Face name="Lumenworks Group" hue="rose" label="Lumenworks Group" /><Face name="Priya Raman" kind="person" hue="azure" label="Priya Raman" /></div>}
    bad={<div className="sr-row"><Avatar name="Lumenworks Group" hue="rose" label="Lumenworks Group" /><Avatar name="Priya Raman" hue="azure" label="Priya Raman" /></div>}
    why="A company is a square face and a person a round one (canon 4.2), so a client space never reads as a colleague; the letters or the logo carry who it is."
    avoid="A company drawn as a round avatar reads as a person, and a count or a dot beside a face is noise the owner ruled out." />;
  if (component === 'BackgroundStatus') return <Comparison
    good={<TopBar crumbs={[{ label: 'Sales' }]} sync={<BackgroundStatus work={[{ id: 'import', label: 'The Sales import', state: 'running', startedAt: 0, done: 3, total: 12 }]} onDismiss={() => {}} />} />}
    bad={<Banner tone="info">Importing Sales from git, please wait…</Banner>}
    why="Work that outlives the click shows in one quiet place in the top bar, and its end goes to the bell, the same in every product."
    avoid="A banner or a spinner of its own on each screen says it a different way in every product, and louder than the work deserves." />;
  if (component === 'Icon') return <Comparison
    good={<Chip tone="success" icon={<Icon name="check" />}>Signed</Chip>}
    bad={<Icon name="check-circle" size={16} />}
    why="A status always carries a word and an icon (canon 5.9), so it never rests on colour or shape alone."
    avoid="An icon on its own leaves the reader to guess the state it stands for." />;
  if (component === 'ScopeLine') return <Comparison
    good={<ScopeLine scope="All 9 forms">in this workspace, counted to 10:19</ScopeLine>}
    bad={<ScopeLine scope="Forms" />}
    why="Say once what the figures count and how fresh they are; every figure says what it counts (canon 4.4 and 10)."
    avoid="A scope with no count and no time leaves every figure under it unanchored." />;
  if (component === 'Person') return <Comparison
    good={<Person name="Priya Raman" detail="Signer" />}
    bad={<span>Priya Raman</span>}
    why="Wherever a person is named in a list or a detail header, draw Person: the face is what people scan for."
    avoid="A bare name is for running prose, not for a row or a header." />;
  if (component === 'Progress') return <Comparison
    good={<Progress label="Importing responses" indeterminate pendingLabel="12 so far" />}
    bad={<Progress label="Importing responses" value={50} showValue />}
    why="When the total is unknown, say what is known: In progress, or 12 so far."
    avoid="Never a percentage for work nobody has counted; half of an unknown total is a guess." />;
  if (component === 'Table') return <Comparison
    good={<Menu><MenuButton label="Sort" value="Newest" /><MenuContent><MenuRadioGroup defaultValue="newest"><MenuRadioItem value="newest">Newest</MenuRadioItem><MenuRadioItem value="oldest">Oldest</MenuRadioItem></MenuRadioGroup></MenuContent></Menu>}
    bad={<Table caption="Documents sorted by a heading" density="compact"><THead><Tr><Th>Name <Icon name="arrow-down" size={12} /></Th><Th>Status</Th></Tr></THead><TBody><Tr><Td>Mutual NDA</Td><Td>Signed</Td></Tr></TBody></Table>}
    why="Sort a list with a MenuButton of radio items in its toolbar."
    avoid="No sortable column headings: only Fennec sorts by column, and the table never grows sortable heads." />;
  if (component === 'Card') return <Comparison
    good={<Card><CardBody size="sm">Signers: Priya Raman, Marcus Ellery</CardBody><CardSep /><CardBody size="sm">Fields: 4 to complete</CardBody></Card>}
    bad={<Card><CardBody size="sm"><Card><CardBody size="sm">Signers: Priya Raman, Marcus Ellery</CardBody></Card></CardBody></Card>}
    why="Cards are white on the white page; divide one card's sections with CardSep."
    avoid="No card inside a card (canon 4.3)." />;
  if (component === 'DetailLayout') return <Comparison
    good={<Card><CardBody size="sm">Renewal on 1 December 2026</CardBody></Card>}
    bad={<div style={{ background: 'var(--fx-panel, var(--fx-surface-2))', padding: 12, borderRadius: 8 }}>Renewal on 1 December 2026</div>}
    why="Content sits on white cards; the panel belongs to chrome: head bands, toolbars and table heads (canon 7.3)."
    avoid="Content on the panel reads as furniture, and the panel is too near the selection wash to carry it." />;
  if (component === 'Timeline') return <Comparison
    good={<NowTag>Now</NowTag>}
    bad={<Chip tone="accent">Now</Chip>}
    why="Ink, and only ink, means now: an ink tag on a hairline that never moves (canon 7.7)."
    avoid="The accent is never now; an accent mark reads as a selection or a link (canon 6)." />;
  if (component === 'CodeBlock') return <Comparison
    good={<CodeBlock label="Order reference" code="NW-48177" />}
    bad={<CodeBlock label="Delivery note" code="Please use the side entrance after 5pm." />}
    why="Mono is for what a machine wrote or you could type, paste or seek to: ids, keys, codes, hashes and timecodes (canon 9)."
    avoid="A sentence in mono reads as something to copy; prose stays in Source Sans." />;
  if (component === 'DateInput') return <Comparison
    good={<DateInput label="Agreement expires" name="expires-good" defaultValue="2026-12-01" />}
    bad={<Field label="Agreement expires"><Input name="expires-bad" defaultValue="1 Dec 2026" /></Field>}
    why="A date is a DateInput: typed day first in the house en-GB order, checked against its bounds, with a calendar beside it, and it posts an ISO day."
    avoid="A plain text field takes any string and posts it as typed, so the server has to guess the date." />;
  if (component === 'SplitButton') return <Comparison
    good={<SplitButton label="Send proposal" onClick={() => {}} menu={<MenuItem onSelect={() => {}}>Send later</MenuItem>} />}
    bad={<ButtonGroup label="Proposal actions"><Button>Send proposal</Button><Button>Send later</Button></ButtonGroup>}
    why="One main action with alternatives is a SplitButton: the main action stays one press."
    avoid="A ButtonGroup is for separate actions that belong together; it gives the alternative the main action's weight." />;
  if (component === 'Message') return <Comparison
    good={<Message author={{ id: 'agent', name: 'Culpeo', kind: 'agent' }} time="2026-11-02T11:22:00Z" machineLine="Culpeo replied from the delivery policy, 11:22">Your order ships on Friday.</Message>}
    bad={<Message author={{ id: 'agent-as-person', name: 'Culpeo', kind: 'person' }} time="2026-11-02T11:22:00Z">Your order ships on Friday.</Message>}
    why="An agent's reply says it is an agent's, with the machine line as its provenance: the one voice for anything a machine produced."
    avoid="A machine's words drawn as a person's hide who wrote them." />;
  if (component === 'BoardCard') return <Comparison
    good={<BoardCard title="Verde Mobility" meta="Close date passed 3 days ago" value="$67,000" tone="urgent" />}
    bad={<BoardCard title="Pearl Textiles" meta="Largest deal this quarter" value="$120,000" tone="urgent" />}
    why="Red is something the viewer can act on now, such as a close date that has passed (canon 6)."
    avoid="A large value is not urgent; red used to decorate stops meaning act now." />;
  if (component === 'ConfirmDialog') return <Comparison
    good={<div className="sr-row"><strong>Void Mutual NDA, Lumenworks?</strong><Button variant="danger">Void document</Button></div>}
    bad={<div className="sr-row"><strong>Are you sure?</strong><Button variant="danger">OK</Button></div>}
    why="A destructive confirm names what it discards and puts the verb on its button; Cancel holds the focus (canon 10)."
    avoid="A question about nothing and an OK button let people confirm without reading." />;
  if (component === 'Figure') return <Comparison
    good={<Figure name="Past close date" value={2} tone="urgent" />}
    bad={<Figure name="All documents" value={24} tone="urgent" />}
    why="A figure's tone says what the fact needs: red for act now, gold for needs doing."
    avoid="Do not use a status tone to decorate a neutral total or make it look selected." />;
  if (component === 'FactsStrip') return <Comparison
    good={<FactsStrip items={[{ label: 'Delivery', value: 'Address refused', sub: 'Check the recipient’s email', tone: 'urgent' }]} />}
    bad={<FactsStrip items={[{ label: 'Delivery', value: 'Address refused', tone: 'urgent' }]} />}
    why="A fact that needs attention or action carries its own words, so colour is never the only signal."
    avoid="A tone with no words leaves people who cannot see the colour with nothing to act on." />;
  if (component === 'EditorToolbar') return <Comparison
    good={<EditorToolbar label="Template formatting" commands={stillCommands} tools={['bold', 'italic', 'underline', '|', 'bulletList', 'orderedList', '|', 'link']} />}
    bad={<EditorToolbar label="Template formatting, every tool" commands={stillCommands} />}
    why="Offer the tools whose output the product keeps. Fennec's template sanitiser keeps marks, lists and links, so that is its toolbar."
    avoid="A heading or a quote the server strips on save is formatting that silently disappears." />;
  if (component === 'VersionDiff') return <Comparison
    good={<VersionDiff before="Payment is due within 30 days." after="Payment is due within 14 days." summary={false} />}
    bad={<p className="sr-row">Payment is due within <Chip tone="danger">30</Chip><Chip tone="success">14</Chip> days.</p>}
    why="Mark a change in ink and muted, with an underline and a strike, and words a screen reader says."
    avoid="Green and red are statuses, and red asks for action now: a change between two versions is neither." />;
  if (component === 'ImageGrid') return <Comparison
    good={<ImageGrid label="Your pictures" onPick={() => {}} images={[{ id: 'tent', src: '/assets/tent.jpg', label: 'Tent pitched by the lake', detail: '640 x 420, added today' }]} />}
    bad={<ImageGrid label="Pictures" onPick={() => {}} images={[{ id: 'tent', src: '/assets/tent.jpg', label: 'IMG_0042.jpg' }]} />}
    why="Name each picture for what it shows and put its size or date under it: the name is its alternative text and its button's name."
    avoid="A camera's file name tells a screen reader's listener nothing, and with no line under it two alike pictures cannot be told apart." />;
  if (component === 'LinkPreview') return <Comparison
    good={<LinkPreview title="Spring at Northwind Outdoor" description="Three tents, two stoves and the boots everyone asked about." image="/assets/tent.jpg" host="northwind-outdoor.example" />}
    bad={<LinkPreview title="Northwind Outdoor | Home | Spring 2026 range of tents, stoves, boots and more" description="" host="" />}
    why="Show the card the way a chat or a network will: a picture, the page's own title, one line, and the host, so the reader sees where it leads before it goes."
    avoid="A title written for a browser tab, with no line and no host, unfurls as a strip nobody can judge." />;
  // journeys: start
  if (component === 'FlowPath') return <Comparison
    good={<FlowPath label="Onboarding" nodes={[{ id: 'a', icon: 'mail', title: 'Send the welcome' }, { id: 'b', icon: 'split', title: 'If they clicked', lanes: [{ id: 'y', label: 'Clicked', nodes: [] }, { id: 'n', label: 'No click recorded', nodes: [{ id: 'c', icon: 'mail', title: 'Send a reminder' }] }] }]} />}
    bad={<FlowPath label="Onboarding" nodes={[{ id: 'a', title: 'Step 1' }, { id: 'b', title: 'Condition', lanes: [{ id: 'y', label: 'Yes', nodes: [] }, { id: 'n', label: 'No', nodes: [{ id: 'c', title: 'Step 3' }] }] }]} />}
    why="Say each step as what it does and name each lane by when it is taken, so the path reads as a sentence before anyone opens a step."
    avoid="Numbered steps and lanes called Yes and No make a person open every card to learn what the flow does." />;
  // journeys: end
  // social: start
  // social: end
  // feedback: start
  if (component === 'ScoreScale') return <Comparison
    good={<ScoreScale name="good" legend="How likely are you to recommend us?" min={0} max={10} defaultValue={9} lowLabel="Not at all likely" highLabel="Extremely likely" hint="0 means not at all likely; 10 means extremely likely." />}
    bad={<ScoreScale name="bad" legend="How likely are you to recommend us?" min={0} max={10} />}
    why="Say what the ends mean under the first and last tile, and choose the number the customer's link already chose, so one press of Send records it."
    avoid="Bare numbers leave the customer to guess which end is good, and a scale that opens empty makes the click in the email count for nothing." />;
  // feedback: end
  // design: start
  if (component === 'LinkSentence') return <Comparison
    good={<LinkSentence parts={[{ href: '#/brief-kit', count: 7, words: 'things wait for you' }, ', ', { href: '#/brief-kit', count: 5, words: 'go out this week' }, ', and ', { href: '#/brief-kit', words: 'your list grew by', count: 55, countAt: 'end' }, '.']} />}
    bad={<LinkSentence parts={['Waiting: ', { href: '#/brief-kit', count: 7, words: '' }, '. Scheduled: ', { href: '#/brief-kit', count: 5, words: '' }, '. New contacts: ', { href: '#/brief-kit', count: 55, words: '' }, '.']} />}
    why="Say the day as the sentence a colleague would say, with each figure a way into its list, so it reads before anyone scans for numbers."
    avoid="Labels and colons turn the sentence back into a dashboard, and bare numbers as links leave a screen reader with nothing to say." />;
  if (component === 'StoryCard') return <Comparison
    good={<StoryCard kicker="The November newsletter" headline="One in three opened it, and the winter checks took most of the clicks." people={{ clicked: 3, opened: 14, notYet: 36 }} />}
    bad={<StoryCard kicker="Campaign report" headline="Open rate 32.1%. Click rate 5.66%. CTOR 17.6%." />}
    why="Lead with the sentence a person would say about the send, then let the dots show the people behind it."
    avoid="A row of rates in the headline reads as a report, and nobody can tell from it whether the send did well." />;
  // design: end
  // listening: start
  // listening: end
  // studio: start
  if (component === 'Proposal') return <Comparison
    good={<Proposal label="From the studio" meta="288 / 300" diff={{ before: 'Twelve days of racking tips start Monday: one check a day, from the label on every beam to the bolts in the floor.', after: 'Twelve days of racking tips start Monday: one check a day.' }} onUse={() => {}} onKeep={() => {}} />}
    bad={<p style={{ margin: 0 }}>Twelve days of racking tips start Monday: one check a day.</p>}
    why="Set the machine's words apart with who wrote them and what would change, and let the person choose: the field changes only when they press Use it."
    avoid="Writing a model's words straight into a person's field, unmarked, leaves them unable to tell what they wrote from what was written for them." />;
  // studio: end
  // blog: start
  if (component === 'SearchPreview') return <Comparison
    good={<SearchPreview siteName="Northwind Outdoor" url="https://journal.northwind-outdoor.example/pitching-in-the-wind" title="How to pitch a tent in the wind" description="Which way to face the door, how deep the pegs go and the two guy lines that matter, from a weekend on the coast." />}
    bad={<SearchPreview siteName="" url="https://journal.northwind-outdoor.example/post-1" title="Northwind Outdoor Journal | Blog | Post | How to pitch a tent in the wind and other camping tips for spring" description="" />}
    why="Write the title a searcher would type, short enough to be read whole, with a line that says what the page gives them: the result is the page's first impression."
    avoid="A title written for a browser tab is cut off before it says anything, and with no description the search engine chooses the words itself." />;
  // blog: end
  // paid: start
  // paid: end
  // small-wins: start
  if (component === 'QrCode') return <Comparison
    good={<QrCode modules={QR_SAMPLE} label="QR code for l.example.com/open-day" size={128} />}
    bad={<QrCode modules={QR_SAMPLE} label="QR code" size={48} />}
    why="Draw the code large enough to scan beside its downloads, and name it for what it opens, so a screen reader says where the code goes."
    avoid="A code drawn tiny cannot be checked by eye or scanned off a screen, and a label of just QR code tells nobody what it opens." />;
  // small-wins: end
  return null;
}

export function SectionDocs({ title }: { title: string }) {
  const route = usePathname().split('?')[0];
  const matches = examples.filter(item => item.page === route && item.section === title);
  // Two modules can export one name (Frame and FrameBreadcrumbs both give Breadcrumbs); their code
  // and table regions on one page then need the module in their names to stay distinct landmarks.
  const named = (item: typeof examples[number]) => examples.filter(other => other.page === route && other.name === item.name && other.key !== item.key).length
    ? `${item.name} from ${item.key.split('/')[0]}` : item.name;
  return <>{matches.map(item => <div key={item.key} className="sr-component-docs" id={componentId(item.key)} tabIndex={-1}>
    <h3><a className="sr-link" href={componentHref(item.page, item.key)}>{item.name}</a> <span className="fx-hint">API and usage</span>{components[item.key]?.deprecated !== undefined && <> <Deprecated /></>}</h3>
    {components[item.key]?.deprecated && <p className="fx-hint">{components[item.key]!.deprecated}</p>}
    <Usage code={item.code} label={`${named(item)} usage`} />
    <PropsTable component={item.key} name={named(item)} />
    <KeyboardTable component={item.key} name={named(item)} />
    <Guidance component={item.name} />
    {item.name === "Tabs" && <Guidance component="selection" />}
  </div>)}</>;
}
