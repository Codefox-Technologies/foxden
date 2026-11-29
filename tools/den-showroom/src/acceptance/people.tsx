import { useState } from 'react';
import { Avatar, Person } from '@brand/react/Avatar';
import { PartsBar, Sparkline, type ChartPart } from '@brand/react/Charts';
import { ChartFrame } from '@brand/react/ChartFrame';
import { CardBody } from '@brand/react/Card';
import { Button, Card, Chip } from '@brand/react/controls';
import { Segmented } from '@brand/react/Filter';
import { PageHeader } from '@brand/react/feedback';
import { Figure, Tiles } from '@brand/react/Figures';
import { HeadBand, KeyFacts, ScopeLine, SectionHead } from '@brand/react/Frame';
import { Icon } from '@brand/react/icons';
import { List, ListItem } from '@brand/react/List';
import { Urgency } from '@brand/react/Marks';
import { WaitGauge } from '@brand/react/Now';
import { hueFor } from '@brand/react/person-hues';
import { toast } from '@brand/react/toast-store';
import { labUrl, markUrl } from '../products';

type Holding = { who: string; subject: string; when: string; wait?: number; words?: string };
type TeamMember = { name: string; id: string; sub: string; agent?: boolean; you?: boolean; load: number; flag?: string; holding: Holding[]; counts: [number, string][]; daily: number[] };
const team: TeamMember[] = [
  { agent: true, name: 'Agent', id: 'agent', sub: 'Answers from approved knowledge', load: 2,
    holding: [{ who: 'Daniel Osei', subject: "Stove won't light after cleaning", wait: 8, words: '8m', when: '11:13' }, { who: 'Megan Price', subject: 'Gift card balance', when: '06:20' }],
    counts: [[4, 'replies'], [0, 'handoffs']], daily: [1, 0, 0, 1, 0, 0, 2] },
  { name: 'Tom Brennan', id: 'tom@northwind-outdoor.example', sub: 'Member · active 5h ago', load: 3, flag: '1 reply overdue',
    holding: [{ who: 'Lucy Evans', subject: 'Refund not received after 10 days', wait: 182, words: '3h 2m', when: '08:19' }, { who: 'Elena Russo', subject: 'Group order: 28 waterproof jackets for DofE', wait: 52, words: '52m', when: '10:29' }, { who: 'James Whitaker', subject: 'Trade account for our guiding company', when: 'Tue 13 Oct' }],
    counts: [[5, 'replies'], [1, 'notes'], [1, 'resolved']], daily: [0, 0, 1, 0, 2, 1, 1] },
  { name: 'Priya Shah', id: 'priya@northwind-outdoor.example', sub: 'Member · active 2h ago', load: 3,
    holding: [{ who: 'Marcus Webb', subject: 'Where is my order NW-48177?', wait: 24, words: '24m', when: '10:57' }, { who: 'Ben Harris', subject: "Can't log in to my account", when: 'Yesterday' }, { who: 'Oliver Grant', subject: 'Return label not working', when: 'Yesterday' }],
    counts: [[5, 'replies'], [1, 'notes'], [2, 'resolved']], daily: [0, 1, 0, 0, 1, 2, 1] },
  { name: 'Maya Okafor', id: 'maya@northwind-outdoor.example', you: true, sub: 'Administrator · active 5h ago', load: 1,
    holding: [{ who: 'Ravi Patel', subject: 'Zip broke on the Torridon jacket', wait: 47, words: '47m', when: '10:34' }],
    counts: [[1, 'replies'], [1, 'notes'], [0, 'resolved']], daily: [0, 0, 0, 0, 0, 0, 1] },
];
const preview = (action: string) => toast(`${action}: preview only.`);
// A status read-out, not a chart of series: how the 12 open conversations stand now. Its marks keep their canon
// meanings: the measure's own accent where people hold them, the machine's grey for the agent, and gold, "needs
// doing", for the ones nobody holds, as on the Unassigned tile beside it.
const holding: ChartPart[] = [{ label: 'With people', value: 7, tone: 'accent' }, { label: 'With the agent', value: 2, tone: 'machine' }, { label: 'Unassigned', value: 3, tone: 'attention' }];
// Each part is one person, so it wears their stored hue, as their face does on the cards below.
const replies = team.filter(member => !member.agent).sort((a, b) => b.counts[0][0] - a.counts[0][0] || a.name.localeCompare(b.name)).map(member => ({ label: member.name.split(' ')[0]!, value: member.counts[0][0], hue: hueFor(member.id) }));
const conversationHref = labUrl('culpeo-conversation');

function HoldingState({ holding }: { holding: Holding }) {
  return holding.wait !== undefined
    ? <WaitGauge elapsed={holding.wait} line={60} breach={240}>Waiting {holding.words}</WaitGauge>
    : <Chip size="sm" tone="info" icon={<Icon name="hourglass" size={12} />}>Awaiting visitor</Chip>;
}

function PersonCard({ member }: { member: TeamMember }) {
  return <Card data-acceptance-team>
    <CardBody><Person name={member.name} detail={member.sub} you={member.you} size="lg" variant="title" hue={member.agent ? undefined : hueFor(member.id)} mark={member.agent ? <img src={markUrl('culpeo', 'head', true)} alt="" /> : undefined} /></CardBody>
    <CardBody><Figure size="row" name={member.agent ? 'Holding now' : 'Open'} value={member.load} />{member.flag && <Urgency tone="attention">{member.flag}</Urgency>}</CardBody>
    <List variant="striped" label={`${member.name}, holding now`}>{member.holding.map(holding => <ListItem key={holding.who} title={holding.who} href={conversationHref} lead={<Avatar name={holding.who} size="xs" label={holding.who} />} sub={holding.subject} meta={holding.when} trail={<HoldingState holding={holding} />} />)}</List>
    <CardBody><KeyFacts columns={member.counts.length} items={member.counts.map(([value, label]) => ({ label: value === 1 ? ({ replies: 'reply', notes: 'note', handoffs: 'handoff' }[label] ?? label) : label, value, figure: true }))} /></CardBody>
    <CardBody><SectionHead as="h3" title="Replies per day" aside={`${member.daily[6]} today`} /><ChartFrame height={36}>{width => <Sparkline label={`${member.name}, replies from 9 to 15 October`} values={member.daily} width={width} max={2} tone="accent" zeroBaseline today={6} />}</ChartFrame><KeyFacts columns={7} items={['F', 'S', 'S', 'M', 'T', 'W', 'T'].map((label, index) => ({ key: String(index), label, value: member.daily[index] }))} /></CardBody>
  </Card>;
}

export function CulpeoPeople() {
  const [sort, setSort] = useState('Most open');
  const members = sort === 'Name' ? [...team].sort((a, b) => a.name.localeCompare(b.name)) : sort === 'Replies' ? [...team].sort((a, b) => b.counts[0][0] - a.counts[0][0]) : team;
  return <><HeadBand composition="overview"><PageHeader title="People" size="overview" description="Who is holding what, and the last 7 days of work across the inboxes you can see." actions={<><Segmented label="People view" value="Cards" options={[{ value: 'Cards', label: 'Cards', icon: <Icon name="layout-grid" /> }, { value: 'Leaderboard', label: 'Leaderboard', icon: <Icon name="trophy" /> }]} onValueChange={() => preview('Leaderboard')} /><Button variant="primary" onClick={() => preview('Pick up unassigned')}><Icon name="user-plus" />Pick up unassigned</Button></>} />
      <ScopeLine icon={<Icon name="inbox" />} scope="Every inbox you can see">· live at 11:21 · a reply is due within 1 hour of the visitor's message, and past 4 hours it is a breach</ScopeLine>
      <Tiles label="Inbox work at 11:21">
        <Figure icon={<Icon name="inbox" />} name="Open conversations" value={12} unit="not resolved" lead href={conversationHref} foot="Resolved by people, last 7 days: 3"><ChartFrame height={8}>{width => <PartsBar label="Open conversations by who holds them" width={width} size="sm" interactive={false} tableView="hidden" parts={holding} />}</ChartFrame></Figure>
        <Figure name="Unassigned" value={3} tone="attention" act href={conversationHref} detail="Nobody is holding these, longest first"><Person name="Fatima Noor" hue={hueFor('contact:fatima-noor')} /><Urgency tone="attention">3h 2m</Urgency></Figure>
        <Figure name="Reply overdue" value={2} unit="past 1 hour" tone="attention" href={conversationHref} detail="None past the 4 hour breach yet, longest first"><Person name="Lucy Evans" hue={hueFor('contact:lucy-evans')} detail="Tom" /><Urgency tone="attention">3h 2m</Urgency></Figure>
        <Figure name="Replies" value={11} unit="by people, 7 days"><ChartFrame height={8}>{width => <PartsBar label="Replies by person, last 7 days" width={width} size="sm" interactive={false} tableView="hidden" parts={replies} />}</ChartFrame></Figure>
      </Tiles>
    </HeadBand>
    <div className="acceptance-culpeo-people"><SectionHead id="team" title="Team" count="3 people + agent" aside="Fri 9 to Thu 15 Oct" actions={<Segmented label="Sort" value={sort} onValueChange={setSort} options={['Most open', 'Replies', 'Name']} />} />
    {members.map(member => <PersonCard key={member.id} member={member} />)}
  </div></>;
}
