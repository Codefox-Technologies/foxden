import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Avatar } from '@brand/react/Avatar';
import { Button, Card } from '@brand/react/controls';
import { List, ListItem } from '@brand/react/List';
import { Transcript, Utterance, type Speaker } from '@brand/react/Transcript';
import { Thread, type ThreadMessage } from '@brand/react/Conversation';
import { Switch } from '@brand/react/Choice';
import { Alert } from '@brand/react/Notice';
import { CodeBlock } from '@brand/react/CodeBlock';
import { Table, THead, Tr, Th, Td } from '@brand/react/Table';
import { VirtualTBody } from '@brand/react/VirtualTable';
import { Chip } from '@brand/react/controls';
import { InUse, Page, Section, Specimen } from '../kit';

/** Deterministic sample data, so a screenshot and a frame-time run see the same rows. */
function random(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const pick = <T,>(next: () => number, items: readonly T[]) => items[Math.floor(next() * items.length)]!;
const firsts = ['Marcus', 'Isabel', 'Daniel', 'Priya', 'Tobias', 'Amara', 'Lena', 'Kwame', 'Sofia', 'Owen', 'Hana', 'Ravi', 'Chloe', 'Mateo', 'Nadia', 'Felix', 'Zainab', 'Elliot', 'Ines', 'Callum'];
const lasts = ['Webb', 'Moreno', 'Osei', 'Shah', 'Reed', 'Okafor', 'Fischer', 'Mensah', 'Rossi', 'Hughes', 'Tanaka', 'Mehta', 'Dubois', 'Alvarez', 'Haddad', 'Novak', 'Bello', 'Grant', 'Moreau', 'Fraser'];
const subjects = ['Where is my order?', 'Stove will not light after cleaning', 'Waterproofing advice for my jacket', 'Can I change the delivery address?', 'Refund for a returned tent', 'The zip on my rucksack has split', 'Do you price match?', 'Boots arrived in the wrong size', 'Is the sleeping bag machine washable?', 'Missing tent pegs in the box', 'When will the trail shoes be back in stock?', 'Gift card not accepted at checkout'];

type Conversation = { id: string; name: string; subject: string; time: string; done: boolean };
export function inbox(count: number): Conversation[] {
  const next = random(48177);
  return Array.from({ length: count }, (_, i) => {
    const minutes = 11 * 60 + 13 - i * 3;
    const day = Math.floor(-minutes / 1440) + (minutes < 0 ? 1 : 0);
    const clock = ((minutes % 1440) + 1440) % 1440;
    const time = day > 0 ? `${day + 1} days ago` : `${String(Math.floor(clock / 60)).padStart(2, '0')}:${String(clock % 60).padStart(2, '0')}`;
    return { id: `c${i}`, name: `${pick(next, firsts)} ${pick(next, lasts)}`, subject: `${pick(next, subjects)}${next() > 0.8 ? ` (order NW-${48000 + Math.floor(next() * 900)})` : ''}`, time, done: next() > 0.85 };
  });
}

const speakers: Speaker[] = [
  { id: 'dana', name: 'Dana Whitfield', hue: 'azure', role: 'Northwind' },
  { id: 'priya', name: 'Priya Raman', hue: 'bronze', role: 'Lumenworks' },
  { id: 'marcus', name: 'Marcus Ellery', hue: 'jade' },
  { id: 'raj', name: 'Raj Mehta', hue: 'rose', role: 'Clinical lead' },
];
const said = ['We can begin onboarding on Monday.', 'I will send the agreement today, with the hosting terms we discussed.', 'Can we go back to the support schedule for a moment?', 'The pilot ran across three sites and the feedback was consistent: people want the summary before the call ends, not the next morning.', 'Yes.', 'That works for us.', 'Who owns the data retention question on your side?', 'Our legal team will want to see the processor agreement before anything is signed, and they usually take about two weeks.', 'Let me check with the delivery team and come back to you.', 'I think the bigger risk is the handover between the night shift and the day team, because that is where the notes get lost today.', 'Agreed.', 'Could you share the slides after the call?'];
export function hourOfTalk(count: number) {
  const next = random(2026);
  let at = 4, speaker = 0;
  return Array.from({ length: count }, (_, i) => {
    if (next() > 0.45) speaker = (speaker + 1 + Math.floor(next() * 3)) % speakers.length;
    const row = { key: `u${i}`, at, speaker: speakers[speaker]!, text: pick(next, said) };
    at += 1 + Math.floor(next() * 5);
    return row;
  });
}

const visitor = { id: 'marcus', name: 'Marcus Webb', kind: 'visitor', hue: 'rose' } as const;
const agentPerson = { id: 'priya', name: 'Priya Shah', kind: 'person', hue: 'bronze' } as const;
const lines = ['Has the courier collected the parcel yet?', 'The depot has confirmed the parcel is on its way.', 'Could you send the tracking link again?', 'I have resent the link to your email address.', 'Thanks, that is everything for today.', 'The replacement boots left the warehouse this morning, and the driver will call ahead before delivery.', 'Is the shop open on Saturday?', 'Yes, from nine until five.'];
export function longThread(count: number): ThreadMessage[] {
  const next = random(99120);
  const start = Date.parse('2026-08-01T09:00:00Z');
  let at = start;
  return Array.from({ length: count }, (_, i) => {
    at += next() > 0.9 ? 86_400_000 * (1 + Math.floor(next() * 3)) : 60_000 * (1 + Math.floor(next() * 4));
    const own = next() > 0.5;
    return { id: `t${i}`, author: own ? agentPerson : visitor, own, status: own ? 'read' : undefined, time: new Date(at).toISOString(), children: pick(next, lines) } satisfies ThreadMessage;
  });
}

/** How many rows the document holds right now, read after each change, so the
 * window can be seen working. Its own component, so counting never re-renders
 * the ten thousand rows around it. */
function Drawn({ root, selector, children }: { root: { current: HTMLElement | null }; selector: string; children: (drawn: number) => ReactNode }) {
  const [drawn, setDrawn] = useState(0);
  useEffect(() => {
    const node = root.current;
    if (!node) return;
    let frame = 0;
    const read = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(() => setDrawn(node.querySelectorAll(selector).length)); };
    read();
    const observer = new MutationObserver(read);
    observer.observe(node, { childList: true, subtree: true });
    return () => { observer.disconnect(); cancelAnimationFrame(frame); };
  }, [root, selector]);
  return <output aria-live="off" data-drawn={drawn}>{children(drawn)}</output>;
}

/** A fixed height and strict containment keep a window change from laying out the rest of the page. */
const scrollBox = (height: number) => ({ height, overflow: 'auto', overscrollBehavior: 'contain', contain: 'strict' } as const);

function LongInbox() {
  const rows = useMemo(() => inbox(10_000), []);
  const [current, setCurrent] = useState('c0');
  const [everyRow, setEveryRow] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  return <div style={{ display: 'grid', gap: 12 }}>
    <Switch label="Draw every row, as before" checked={everyRow} onCheckedChange={setEveryRow} />
    <Card title="Northwind Outdoor" count={rows.length.toLocaleString('en-GB')} aside={<Drawn root={box} selector=".fx-list-item">{drawn => `${drawn.toLocaleString('en-GB')} rows in the document`}</Drawn>} ruled>
      <div ref={box} data-long-scroller="inbox" style={scrollBox(560)} role="region" aria-label="Northwind inbox, scrollable" tabIndex={-1}>
        <List key={String(everyRow)} label="Northwind inbox" roving variant="dense" virtual={everyRow ? undefined : true}>
          {rows.map(row => <ListItem key={row.id} title={row.name} lead={<Avatar name={row.name} size="md" />} sub={row.subject} meta={row.time} current={current === row.id} done={row.done} onSelect={() => setCurrent(row.id)} />)}
        </List>
      </div>
    </Card>
  </div>;
}

function StripedList() {
  const rows = useMemo(() => inbox(1_000), []);
  return <div style={scrollBox(320)} role="region" aria-label="Archived conversations, scrollable" tabIndex={-1}><List label="Archived conversations" variant="striped" virtual>{rows.map(row => <ListItem key={row.id} title={row.name} sub={row.subject} meta={row.time} href={`#/long-kit?conversation=${row.id}`} />)}</List></div>;
}

function ShortList() {
  const rows = useMemo(() => inbox(150), []);
  return <div style={scrollBox(320)} role="region" aria-label="Today's conversations, scrollable" tabIndex={0}><List label="Today" variant="dense" virtual>{rows.map(row => <ListItem key={row.id} title={row.name} sub={row.subject} meta={row.time} />)}</List></div>;
}

const STATUS = [['Delivered', 'success'], ['In transit', 'info'], ['Awaiting stock', 'warning'], ['Refunded', 'neutral']] as const;
function LongTable() {
  const rows = useMemo(() => inbox(10_000).map((row, i) => ({ ...row, order: `NW-${String(48177 - i).padStart(5, '0')}`, status: STATUS[(i * 7) % 4]!, total: 24 + ((i * 3917) % 41000) / 100 })), []);
  return <Table caption="Northwind orders" captionVisible layout="fixed" maxHeight={480}>
    <THead><Tr><Th width="22%">Order</Th><Th>Customer</Th><Th width="22%">Status</Th><Th width="16%" numeric>Total</Th></Tr></THead>
    <VirtualTBody>{rows.map(row => <Tr key={row.id}><Td><a href={`#/long-kit?order=${row.order}`}>{row.order}</a></Td><Td>{row.name}</Td><Td><Chip tone={row.status[1]}>{row.status[0]}</Chip></Td><Td numeric>£{row.total.toFixed(2)}</Td></Tr>)}</VirtualTBody>
  </Table>;
}

function LongTranscript() {
  const rows = useMemo(() => hourOfTalk(1_200), []);
  const [current, setCurrent] = useState(rows[40]!.at);
  const box = useRef<HTMLDivElement>(null);
  const last = rows.at(-1)!.at;
  const jump = rows.find(row => row.at >= 42 * 60)!.at;
  return <Card title="Northwind pilot review" subtitle={`${rows.length.toLocaleString('en-GB')} utterances, ${Math.floor(last / 60)} minutes`} aside={<Drawn root={box} selector=".fx-utterance">{drawn => `${drawn} in the document`}</Drawn>} ruled actions={<Button size="sm" onClick={() => setCurrent(jump)}>Play from 42:00</Button>}>
    <div ref={box} data-long-scroller="transcript" style={scrollBox(480)} role="region" aria-label="Transcript, scrollable" tabIndex={-1}>
      <Transcript aria-label="Northwind pilot review transcript" virtual follow current={current} onSeek={setCurrent}>
        {rows.map(row => <Utterance key={row.key} at={row.at} speaker={row.speaker}>{row.text}</Utterance>)}
      </Transcript>
    </div>
  </Card>;
}

function LongThread() {
  const [rows, setRows] = useState(() => longThread(2_000));
  const host = useRef<HTMLDivElement>(null);
  return <div ref={host} style={{ display: 'grid', gap: 12 }}>
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'center' }}>
      <Button size="sm" onClick={() => setRows(previous => [...previous, { id: `t${previous.length}`, author: visitor, time: new Date(Date.parse(previous.at(-1)!.time as string) + 60_000).toISOString(), children: `Courier update ${previous.length - 1_999}: the parcel is out for delivery.` }])}>Receive a message</Button>
      <span className="fx-hint"><Drawn root={host} selector=".fx-message">{drawn => `${drawn} of ${rows.length.toLocaleString('en-GB')} messages in the document`}</Drawn></span>
    </div>
    <Thread label="Marcus Webb, since August" messages={rows} now={rows.at(-1)!.time} virtual style={{ maxHeight: 520 }} />
  </div>;
}

const hookUsage = `import { useVirtualRows, virtualChildren } from "@brand/react/use-virtual-rows";
import { rowPosition, shouldVirtualise } from "@brand/react/virtual-rows";

function Calls({ calls }: { calls: readonly Call[] }) {
  const rows = useVirtualRows({
    count: calls.length,
    enabled: shouldVirtualise(calls.length, true), // more than 200 rows
    estimate: 56,                                   // px, before a row is measured
    keyOf: index => calls[index].id,
  });
  return (
    <ul ref={rows.container} style={rows.style} className="fx-list" aria-label="Calls">
      {virtualChildren(rows.plan, "li", index => (
        <li key={calls[index].id} {...(rows.enabled ? rowPosition(index, calls.length) : {})}>
          {calls[index].caller}
        </li>
      ))}
    </ul>
  );
}`;

function Note({ children }: { children: ReactNode }) { return <p className="fx-hint" style={{ margin: 0, maxWidth: '72ch' }}>{children}</p>; }

export function LongKitPage() {
  return <Page title="Long lists" lede="Ten thousand rows, drawn a window at a time: the list, the transcript and the thread keep their markup, their keyboard and their meaning.">
    <InUse>
      <LongInbox />
    </InUse>
    <Section title="Virtual List" lede="An inbox of 10,000 conversations. Only the rows near the viewport are in the document; arrows, Home, End and typeahead still reach every row, and the focused row stays drawn when you scroll away from it.">
      <div className="sr-grid-2">
        <Specimen caption="Striped, 1,000 rows: the stripes stay put"><StripedList /></Specimen>
        <Specimen caption="150 rows with virtual on: drawn whole"><ShortList /></Specimen>
      </div>
      <Note>Opt in with <code>virtual</code>. Past 200 rows (or the number you pass) the list draws a window; below it, it renders exactly as before, so a server-rendered page still paints real rows first. Each drawn row carries <code>aria-posinset</code> and <code>aria-setsize</code>, so a screen reader still hears “row 4,212 of 10,000”.</Note>
    </Section>
    <Section title="Virtual Transcript" lede="An hour of a meeting is over a thousand utterances. Rows are measured as they are drawn, so long and short turns keep their real heights, and a turn that grows above you does not move what you are reading. With follow, the current utterance is brought into view as playback moves, drawn first if it was not.">
      <Specimen caption="Northwind pilot review, an hour" wide><LongTranscript /></Specimen>
    </Section>
    <Section title="Virtual Thread" lede="A conversation opens at its newest message. The newest group always stays drawn, so a reply that arrives while you read older history is still announced and still offers Jump to latest; history drawn as you scroll is never announced as new.">
      <Specimen caption="2,000 messages since August" wide><LongThread /></Specimen>
    </Section>
    <Section title="Virtual Table" lede="Ten thousand orders under a sticky heading. VirtualTBody stands in for TBody: its own client module, so the rest of the table stays a server component. Each drawn row carries aria-rowindex and the table aria-rowcount; give the table fixed layout so its columns do not follow the rows that happen to be drawn.">
      <Specimen caption="Northwind orders, 10,000 rows" wide><LongTable /></Specimen>
    </Section>
    <Section title="useVirtualRows" lede="The hook behind all three, for a product's own long list: rows stay in normal flow in their own list element, with spacers for the rows that are not drawn.">
      <CodeBlock label="A product's own windowed list" language="TSX" code={hookUsage} />
      <Note>Give the scroller a fixed height and <code>contain: strict</code>: drawing a new window then lays out only the list, not the page around it.</Note>
      <Alert tone="info" title="What windowing costs">Rows that are not drawn are not in the document, so the browser's find in page cannot reach them and printing shows only the window. Search through the product (Transcript's <code>highlight</code>, a list's filter) and scroll to the hit; keep lists you expect to be printed or searched with find in page below the threshold, or leave <code>virtual</code> off.</Alert>
    </Section>
  </Page>;
}
