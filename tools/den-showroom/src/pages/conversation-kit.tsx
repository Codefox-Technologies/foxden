import { useEffect, useRef, useState, type ComponentProps } from 'react';
import { Thread, MessageGroup, Message, ThreadDivider, ThreadEvent, TypingIndicator, type ThreadMessage } from '@brand/react/Conversation';
import { Composer, type ComposerSubmission } from '@brand/react/Composer';
import { streamText } from '@brand/react/thread-state';
import { Button, Card, CardBody } from '@brand/react/controls';
import { Force, InUse, Page, Section, Specimen } from '../kit';
import { Preview } from '../examples';

const now = '2026-11-02T11:21:00Z';
const marcus = { id: 'marcus', name: 'Marcus Webb', kind: 'visitor', hue: 'rose' } as const;
const priya = { id: 'priya', name: 'Priya Shah', kind: 'person', hue: 'bronze' } as const;
const agent = { id: 'culpeo', name: 'Culpeo assistant', kind: 'agent' } as const;
const people = [{ id: 'priya', name: 'Priya Shah', detail: 'Customer support' }, { id: 'tobias', name: 'Tobias Reed', detail: 'Warehouse liaison' }];
const initial: ThreadMessage[] = [
  { id: 'm1', author: marcus, time: '2026-11-02T09:09:00Z', children: "My order was meant to arrive Tuesday and tracking hasn't moved since Monday morning. Can you check what's going on?" },
  { id: 'm2', author: priya, own: true, time: '2026-11-02T09:19:00Z', status: 'read', children: "Hi Marcus, the parcel is held at the Daventry hub after a sorting delay. I've raised it with the courier and asked them to prioritise it." },
  { id: 'm3', author: priya, own: true, note: true, time: '2026-11-02T09:21:00Z', children: 'Courier ticket DPD-99120 opened. Chase tomorrow at 10:00 if there is no movement.' },
  { id: 'm4', author: marcus, time: '2026-11-02T10:57:00Z', children: "Thanks. I'm heading off on Saturday so I need the boots before Friday. Is there anything else you can do?" },
];
function Streaming() {
  const [stream, setStream] = useState({ text: '', done: true }), [turn, setTurn] = useState(0);
  const timer = useRef<ReturnType<typeof setInterval> | undefined>(undefined);
  useEffect(() => () => clearInterval(timer.current), []);
  function start() {
    clearInterval(timer.current); setTurn(n => n + 1); setStream({ text: '', done: false });
    const chunks = ['The renewal ', 'template asks for ', 'a named approver. ', 'Priya Shah can ', 'review the delivery ', 'commitment before ', 'you send it.'];
    let index = 0;
    timer.current = setInterval(() => {
      const delta = chunks[index++];
      setStream(previous => streamText(previous, { delta, done: index === chunks.length }));
      if (index === chunks.length) clearInterval(timer.current);
    }, 240);
  }
  return <div style={{ display: 'grid', gap: 12 }}><Button onClick={start} disabled={!stream.done} size="sm">Stream an agent reply</Button>
    <Thread label="Agent drafting demonstration" now={now} messages={turn ? [{ id: `stream-${turn}`, author: agent, time: now, status: stream.done ? 'sent' : 'streaming', children: stream.text, machineLine: stream.done ? 'Drafted from the renewal template' : 'Reading the renewal template' }] : []}>
      {!turn && <ThreadEvent>The assistant is ready to draft a reply.</ThreadEvent>}
    </Thread></div>;
}
function ArrivalDemo() {
  const [rows, setRows] = useState<ThreadMessage[]>(Array.from({ length: 9 }, (_, i) => ({ id: `history-${i}`, author: i % 2 ? priya : marcus, own: !!(i % 2), time: `2026-11-02T09:${String(i * 5).padStart(2, '0')}:00Z`, children: ['Could you confirm the delivery address?', 'The order is going to our Keswick shop.', 'Is the warehouse open on Friday?', 'Yes, the loading bay opens at seven.', 'Please use the side entrance for deliveries.', 'I have passed those instructions to the depot.', 'Will the driver call ahead?', 'The depot has your mobile number.', 'Thank you. I will keep my phone nearby.'][i] })));
  return <div style={{ display: 'grid', gap: 12 }}><Button size="sm" onClick={() => setRows(previous => [...previous, { id: `arrival-${previous.length}`, author: priya, time: now, children: `Courier update ${previous.length - 8}: the depot has confirmed the parcel is on its way.` }])}>Receive a courier update</Button><Thread label="Scroll up, then receive an update" messages={rows} now={now} style={{ maxHeight: 280 }} /></div>;
}
function DraftDemo({ fail = false, ...props }: Partial<ComponentProps<typeof Composer>> & { fail?: boolean }) {
  const [sent, setSent] = useState(''); const attempts = useRef(0);
  return <div style={{ display: 'grid', gap: 8 }}><Composer name="message" people={people} {...props} onSubmit={async ({ text, files, mode }) => {
    await new Promise(resolve => setTimeout(resolve, 900));
    if (fail && attempts.current++ === 0) throw new Error('The courier connection dropped. Your draft is kept; try Send again.');
    setSent(`${mode === 'note' ? 'Note added' : 'Sent'}: ${text || `${files.length} attachments`}`);
  }} /><span className="fx-thread-event" role="status">{sent}</span></div>;
}
function ConversationExample() {
  const [rows, setRows] = useState(initial);
  async function send({ text, files, mode }: ComposerSubmission) {
    await new Promise(resolve => setTimeout(resolve, 650));
    setRows(previous => [...previous, { id: `reply-${previous.length}`, author: priya, own: true, time: now, note: mode === 'note', children: text, attachments: files.map(file => ({ name: file.name, size: file.size, type: file.type })) }]);
  }
  return <Card title="Marcus Webb" subtitle="Where is my order NW-48177?"><Thread label="Conversation with Marcus Webb" messages={rows} firstUnreadId="m4" now={now} /><CardBody><Composer name="reply" label="Reply to Marcus" replyingAs="Priya Shah" allowNotes people={people} draftKey="showroom:conversation:marcus" onSubmit={send} /></CardBody></Card>;
}
function ControlledComposer() {
  const [value, setValue] = useState('The revised delivery date is Friday.');
  return <Composer name="controlled" label="Delivery confirmation" showLabel value={value} onValueChange={setValue} onSubmit={() => {}} attachments={false} />;
}
function RetryMessage() {
  const [sent, setSent] = useState(false);
  return <Message author={priya} time={now} own status={sent ? 'sent' : 'failed'} error="The connection dropped before delivery." onRetry={() => setSent(true)}>Your Friday delivery slot is reserved.</Message>;
}
export function ConversationKitPage() {
  return <Page title="Conversation" lede="People, visitors and agents in one thread. A message keeps its words while it sends; a reader keeps their place while new replies arrive.">
    <InUse>
      <Section title="Northwind Outdoor, order NW-48177" lede="Culpeo's support conversation, composed from the library. Reply, attach evidence, mention a colleague or keep an internal note."><Specimen wide caption="A live conversation with a saved draft"><ConversationExample /></Specimen></Section>
    </InUse>
    <Section title="Thread" lede="A conversation as a live log of messages, grouped by day, with a New messages line. Screen readers hear new replies politely as they arrive."><div className="sr-grid">
      <Specimen wide caption="History, day changes and an unread boundary"><Thread label="Delivery history" now={now} firstUnreadId="today" messages={[
        { id: 'monday', author: priya, time: '2026-10-26T11:00:00Z', children: 'Your order has left the warehouse.' },
        { id: 'yesterday', author: marcus, time: '2026-11-01T17:04:00Z', children: 'The tracking page still shows Daventry.' },
        { id: 'today', author: priya, own: true, time: now, children: 'I will call the depot this morning.' },
      ]} /></Specimen>
      <Specimen caption="Empty conversation"><Thread label="New conversation"><ThreadEvent>No messages yet. Send a reply below.</ThreadEvent></Thread></Specimen>
      <Specimen wide caption="Scroll up before receiving an update to reveal Jump to latest"><ArrivalDemo /></Specimen>
    </div></Section>
    <Section title="MessageGroup" lede="Consecutive messages from one author within five minutes share a group. An audience change, midnight or the unread boundary starts another group. Later messages repeat only a changed minute; plain delivery appears on the last own message.">
      <Specimen wide caption="Two nearby replies and a later update"><Thread label="Grouped delivery replies" now={now} messages={[
        { id: 'g1', author: priya, own: true, time: '2026-11-02T10:00:00Z', children: 'The depot has located your parcel.' },
        { id: 'g1b', author: priya, own: true, time: '2026-11-02T10:00:30Z', children: 'The label is intact and ready for dispatch.' },
        { id: 'g2', author: priya, own: true, time: '2026-11-02T10:03:00Z', children: 'It is booked onto the next van.' },
        { id: 'g3', author: priya, own: true, time: '2026-11-02T10:09:00Z', children: 'The driver will call when they are close.' },
      ]} /></Specimen>
      <Specimen caption="Manually composed group"><MessageGroup label="Marcus, two messages"><Message author={marcus} time={now}>The shop opens at nine.</Message><Message author={marcus} time={now} continuation>Please ring the loading bay bell.</Message></MessageGroup></Specimen>
    </Section>
    <Section title="Message" lede="One message from a person, a visitor or an agent, with its delivery state. An internal note is marked as private, and a failed message offers a retry."><div className="sr-grid">
      <Specimen caption="Visitor message"><Message author={marcus} time={now}>Could the driver leave it with reception?</Message></Specimen>
      <Specimen caption="Your reply, read"><Message author={priya} time={now} own status="read">Reception is now on the delivery instructions.</Message></Specimen>
      <Specimen caption="Edited reply"><Message author={priya} time={now} own edited>The loading bay closes at 17:30.</Message></Specimen>
      <Specimen caption="Internal note"><Message author={priya} time={now} own note>@Tobias Reed, please confirm the depot has accepted this instruction.</Message></Specimen>
      <Specimen caption="Colleague reply"><Message author={{ id: 'tobias', name: 'Tobias Reed', kind: 'person', hue: 'jade' }} time={now}>The warehouse team has confirmed the entrance code.</Message></Specimen>
      <Specimen caption="Agent with provenance"><Message author={agent} time={now} machineLine="Searched 3 documents">The returns policy allows unopened boots to be exchanged within 30 days.</Message></Specimen>
      <Specimen caption="Sending"><Message author={priya} time={now} own status="sending">I am sending you the updated tracking link.</Message></Specimen>
      <Specimen caption="Failed, with a working retry"><RetryMessage /></Specimen>
      <Specimen wide caption="Partial text stays quiet, then the completed reply is announced once"><Streaming /></Specimen>
      <Specimen caption="Attachment chips"><Message author={priya} time={now} attachments={[{ name: 'Delivery instructions.pdf', size: 185200, type: 'application/pdf' }, { name: 'Loading bay.jpg', size: 92000, type: 'image/jpeg' }]}>These show the entrance the driver should use.</Message></Specimen>
      <Specimen caption="Long URL and name at 260px"><div style={{ width: '100%', maxWidth: 260 }}><Message author={{ name: 'Alexandra Montgomery-Wetherby', kind: 'person' }} time={now}>The complete delivery reference is <a href="https://northwind.example/track/NW48177DaventryWarehouseLoadingBayFriday">https://northwind.example/track/NW48177DaventryWarehouseLoadingBayFriday</a>.</Message></div></Specimen>
      {['hover', 'focus', 'pressed'].map(state => <Specimen key={state} caption={`Retry control, ${state}`}><Force state={state}><Message author={priya} time={now} own status="failed" error="Not delivered. Check your connection, then retry." onRetry={() => {}}>Please confirm the collection slot for order NW-48177.</Message></Force></Specimen>)}
    </div></Section>
    <Section title="ThreadDivider" lede="A calendar label or unread boundary. The words remain visible at narrow widths."><div className="sr-grid"><Specimen caption="Calendar day"><ThreadDivider>Monday 2 November</ThreadDivider></Specimen><Specimen caption="Unread boundary"><ThreadDivider unread /></Specimen></div></Section>
    <Section title="ThreadEvent" lede="A centred system line with an optional HH:mm timestamp. The full date and zone stay in its tooltip."><div className="sr-grid"><Specimen caption="Assignment"><ThreadEvent time={now}>Priya assigned this to Tobias</ThreadEvent></Specimen><Specimen caption="Outcome"><ThreadEvent time={now}>Conversation closed</ThreadEvent></Specimen></div></Section>
    <Section title="TypingIndicator" lede="Shows who is typing in a conversation, with three quiet dots that stop under reduced motion."><div className="sr-grid"><Specimen caption="Team member"><TypingIndicator name="Priya" /></Specimen><Specimen caption="Visitor"><TypingIndicator name="Marcus" /></Specimen></div></Section>
    <Section title="Composer" lede="Where a reply or an internal note is written, with attachments, mentions and a send button. A draft survives switching between reply and note, and files survive a failed send."><div className="sr-grid">
      <Specimen wide caption="Persistent draft, mentions, attachments and internal notes"><DraftDemo draftKey="showroom:conversation:compose" allowNotes replyingAs="Maya Okafor" label="Message the support team" /></Specimen>
      <Specimen caption="Controlled text"><ControlledComposer /></Specimen>
      <Specimen caption="First send fails, second succeeds"><DraftDemo fail defaultValue="The replacement boots are reserved for Marcus." label="Retry delivery confirmation" /></Specimen>
      <Specimen caption="Near the character limit"><DraftDemo maxLength={100} defaultValue="The courier has confirmed Friday delivery. Please keep the loading bay clear between nine and ten." label="Courier instruction" attachments={false} /></Specimen>
      <Specimen caption="Disabled"><DraftDemo disabled defaultValue="Waiting for permission to reply." label="Reply unavailable" /></Specimen>
      <Specimen caption="Read-only"><DraftDemo readOnly defaultValue="This archived conversation is kept for reference." label="Archived reply" /></Specimen>
      <Specimen caption="Internal note ground"><DraftDemo allowNotes defaultMode="note" label="Warehouse note" placeholder="Add a note for your team…" /></Specimen>
      <Specimen caption="Grows to eight rows, then scrolls"><DraftDemo label="Delivery checklist" defaultValue={'Before delivery:\nConfirm the address.\nCheck the gate code.\nCall the warehouse.\nPrint the label.\nReserve the replacement.\nInform the driver.\nSend the reference.\nCheck Friday availability.\nClose the courier ticket.'} /></Specimen>
      <Specimen caption="Narrow composer"><div style={{ width: '100%', maxWidth: 280 }}><DraftDemo label="Short follow-up" placeholder="Ask about collection…" allowNotes /></div></Specimen>
      {['hover', 'focus', 'pressed'].map(state => <Specimen key={state} caption={`Send, ${state}`}><Force state={state} target="button[type=submit]"><DraftDemo label={`Delivery reply, ${state}`} defaultValue="Your boots are ready to collect from the Daventry warehouse on Friday." attachments={false} /></Force></Specimen>)}
    </div></Section>
    <Section title="ThreadViewport" lede="The scroll region and polite log around a thread. It owns the thread's scrolling and announces each completed message once, while a reply that is still streaming stays quiet.">
      <Specimen wide caption="Around a thread"><Preview of="Composer/ThreadViewport" /></Specimen>
    </Section>
    <Section title="SubmitChordHint" lede="The send chord drawn on the button that sends. It is hidden from screen readers because it is a picture of the shortcut; name the shortcut with aria-keyshortcuts on the button. Pass the product's key-cap class: .fx-kbd on ui.css.">
      <Specimen caption="On the send button"><Preview of="submit-chord/SubmitChordHint" /></Specimen>
    </Section>
  </Page>;
}
