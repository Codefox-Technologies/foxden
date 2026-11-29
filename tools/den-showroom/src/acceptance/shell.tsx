import { useLayoutEffect, useState, type ReactNode } from 'react';
import type { EmailPreferences, EmailWhen } from '../../../../packages/shared/src/notifications/email';
import byline from '@brand/assets/lockups/byline-dark.svg?url';
import { AppSwitcher } from '@brand/react/AppSwitcher';
import { Rail, type RailGroup } from '@brand/react/Rail';
import { thingsGroup } from '@brand/react/Things';
import { Button, Chip } from '@brand/react/controls';
import { Icon, type IconName } from '@brand/react/icons';
import { TopBar, SyncState } from '@brand/react/Frame';
import { Help } from '@brand/react/Help';
import { Kbd } from '@brand/react/Kbd';
import { NotificationBell, type NotificationEmailSettings, type NotificationFeed } from '@brand/react/Notifications';
import { SuiteKeys, PaletteTrigger } from '@brand/react/CommandPalette';
import { MachineLine } from '@brand/react/MachineLine';
import { toast } from '@brand/react/Toaster';
import { PRODUCTS, markUrl } from '../products';
import { Sheets } from '../sheets';
import { navigate } from '../stubs/next-navigation';
import { ACCEPTANCE_SCREENS, type AcceptanceSlug } from './screens';
import type { AppId } from '../../../../packages/shared/src/contracts/events';

type NavRow = [label: string, icon: IconName, key: string, badge?: ReactNode, slug?: AcceptanceSlug];
type NavGroup = [label: string, rows: NavRow[]];
const NAV: Record<string, NavGroup[]> = {
  fennec: [
    ['', [['Overview', 'layout-dashboard', 'o', undefined, 'fennec-overview'], ['Tasks', 'square-check-big', 't', 5]]],
    ['Pipeline', [['Leads', 'inbox', 'l', 22], ['Opportunities', 'kanban', 'p', 22], ['Win-Back Hub', 'rotate-ccw', 'w', 2]]],
    ['Accounts', [['Companies', 'building-2', 'c'], ['Contacts', 'users', 'n']]],
    ['Partners', [['Partnership Leads', 'handshake', 'a'], ['Partners', 'heart-handshake', 'r']]],
    ['Insights', [['Reports', 'chart-no-axes-column', 'e'], ['Settings', 'settings', 's']]],
  ],
  pampas: [['', [['Forms', 'file-text', 'f', 9, 'pampas-forms'], ['Activity', 'activity', 'a'], ['Settings', 'settings', 's']]]],
  corsac: [
    ['', [['Documents', 'files', 'd', 6, 'corsac-documents'], ['Templates', 'layout-template', 't', 2]]],
    ['Instance and access', [['Instance', 'home', 'i'], ['People', 'users', 'p'], ['Organization', 'building-2', 'o'], ['Sharing', 'eye', 's']]],
    ['Automation', [['API keys', 'key-round', 'a'], ['Connect to Claude', 'plug', 'c'], ['Webhooks', 'webhook', 'w'], ['Jobs', 'layers', 'j']]],
  ],
  library: [
    ['', [['Home', 'home', 'h'], ['Graph', 'waypoints', 'r'], ['Rooms', 'briefcase', 'o'], ['Settings', 'settings', 's']]],
    ['Spaces', [['Foxden', 'git-branch', 'f'], ['Personal', 'user-round', 'p'], ['Sales', 'library', 'a', undefined, 'library-documents'], ['Sales restricted', 'library', 'l']]],
  ],
  cape: [['', [['Console', 'headset', 'c'], ['Calls', 'list', 'a', undefined, 'cape-calls'], ['Worklist', 'list-checks', 'w', 3], ['Team', 'users', 't'], ['Reports', 'chart-column', 'r'], ['Admin', 'settings', 'd']]]],
  communications: [['', [['Inbox', 'inbox', 'i', 12], ['People', 'users', 'p', undefined, 'culpeo-people'], ['Knowledge', 'book-open', 'k']]], ['Workspace', [['Settings', 'settings', 's'], ['About', 'info', 'a']]]],
  recall: [['', [['Meetings', 'list', 'm', '6 upcoming', 'arctic-meeting-summary'], ['Calendar', 'calendar-days', 'c'], ['People', 'users', 'p']]], ['Library', [['Archived', 'archive', 'a']]], ['Workspace', [['Settings', 'settings', 's']]]],
};
/** Vulpes' client spaces, the preview's own, as a capped group of things (canon 4.2):
 * the lab's pins and recents, faces in place of a kind icon, and no g letters. */
const VULPES_CLIENTS = ['Acme Logistics', 'Alder & Finch', 'Bluegate Analytics', 'Brightwater Foods', 'Cobalt Freight', 'Contoso Retail', 'Driftwood Media', 'Evergreen Clinics', 'Fabrikam Holdings', 'Fernhill Insurance', 'Granite Peak Energy', 'Harbor Lane Property', 'Ironbark Mining', 'Juniper Health', 'Kestrel Aviation', 'Lumen Education', 'Maple & Stone', 'Northwind Traders', 'Orchard Row Studios', 'Pinecrest Finance', 'Quarry Hill Labs', 'Redfern Outdoor', 'Saltmarsh Software', 'Tidewater Shipping'];
const VULPES_PINNED = ['Northwind Traders', 'Fabrikam Holdings'];
const VULPES_RECENT = ['Acme Logistics', 'Kestrel Aviation', 'Pinecrest Finance', 'Saltmarsh Software', 'Cobalt Freight', 'Harbor Lane Property'];
const preview = (slug: string, name: string) => `/acceptance/${slug}?preview=${encodeURIComponent(name)}`;
function clientsOf(slug: AcceptanceSlug) {
  return thingsGroup({ label: 'Clients', plural: 'clients', things: VULPES_CLIENTS.map(name => ({ href: preview(slug, name), label: name, party: 'company' as const })),
    pinned: VULPES_PINNED.map(name => preview(slug, name)), recent: VULPES_RECENT.map(name => preview(slug, name)), allHref: preview(slug, 'All clients') });
}
const searchWords: Record<string, string> = { fennec: 'people, deals', pampas: 'forms', corsac: 'documents', library: 'pages', cape: 'calls', communications: 'people, chats', recall: 'meetings' };
const accounts: Record<string, [string, string, string]> = {
  fennec: ['Anselm Clarke', 'anselm@codefox.example', 'Admin'], pampas: ['Maya Okafor', 'maya@northwind-outdoor.example', 'Admin'],
  corsac: ['Dana Whitfield', 'dana@northwind.example', 'Admin'], library: ['Anselm Clarke', 'anselm@codefox.example', 'Admin'],
  cape: ['Maya Okafor', 'maya@northwind-outdoor.example', 'Admin'], communications: ['Maya Okafor', 'maya@northwind-outdoor.example', 'Administrator'],
  recall: ['Priya Raman', 'priya@northwind.example', 'Admin'],
};
const CRUMBS: Record<AcceptanceSlug, string[]> = {
  'fennec-overview': ['Overview'], 'pampas-forms': ['Forms'],
  'pampas-results': ['Forms', 'Customer experience survey Q3', 'Summary'],
  'corsac-documents': ['Northwind Group', 'Documents'], 'corsac-builder': ['Documents', 'Q4 Renewal Order Form, Lumenworks'],
  'library-documents': ['Spaces', 'Sales'], 'cape-calls': ['Northwind Outdoor', 'Calls'], 'culpeo-people': ['Northwind Outdoor', 'People'],
  'arctic-meeting-summary': ['Meetings', 'Yesterday', 'Q4 pricing review with Halcyon Health'],
  'arctic-meeting-transcript': ['Meetings', 'Yesterday', 'Q4 pricing review with Halcyon Health'],
  'culpeo-conversation': ['Northwind Outdoor', 'Inbox', 'Marcus Webb'],
  'fennec-opportunities': ['Pipeline', 'Opportunities'],
  'arctic-calendar': ['Calendar', 'October 2026'],
  'library-document': ['Sales', 'Running objections', 'Running Objections'],
  'cape-call': ['Calls', 'Support line, 11:21'],
  'corsac-document-pending': ['Documents', 'Mutual NDA, Lumenworks'],
};

const PART_TWO_NAV: Partial<Record<AcceptanceSlug, string>> = {
  'culpeo-conversation': 'Inbox', 'fennec-opportunities': 'Opportunities', 'arctic-calendar': 'Calendar',
  'library-document': 'Sales', 'cape-call': 'Calls', 'corsac-document-pending': 'Documents',
};

/** The preview's feed: a supplied feed (the shape `useNotificationFeed` returns), held in memory so read, clear and
 * the settings all work without a server. A product with a realtime or query-backed feed hands the bell the same. */
type Notice = { id: string; createdAt: string; readAt: string | null; who: string | null; what: string; context: string; tone: 'accent' | 'success' | 'warning' | 'danger'; icon: IconName };
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
const NOTICES: Notice[] = [
  { id: 'n1', createdAt: ago(4), readAt: null, who: 'Priya Raman', what: 'signed Mutual NDA', context: 'Lumenworks', tone: 'success', icon: 'signature' },
  { id: 'n2', createdAt: ago(38), readAt: null, who: 'Marcus Ellery', what: 'mentioned you in Q4 renewal terms', context: 'Northwind Group', tone: 'accent', icon: 'at-sign' },
  { id: 'n3', createdAt: ago(130), readAt: null, who: null, what: 'Order form expires tomorrow before everyone has signed', context: 'Halcyon Health', tone: 'warning', icon: 'clock' },
  { id: 'n4', createdAt: ago(60 * 26), readAt: ago(60 * 20), who: 'Dana Whitfield', what: 'assigned you the Bluegate onboarding pack', context: 'Bluegate Analytics', tone: 'accent', icon: 'user-plus' },
  { id: 'n5', createdAt: ago(60 * 50), readAt: ago(60 * 49), who: 'Ines Okoro', what: 'declined to sign Supplier agreement', context: 'Cobalt Freight', tone: 'danger', icon: 'x' },
  { id: 'n6', createdAt: ago(60 * 24 * 6), readAt: ago(60 * 24 * 6), who: null, what: 'Master services agreement is complete. Everyone has signed.', context: 'Kestrel Aviation', tone: 'success', icon: 'check' },
];
const TOPICS: EmailPreferences['topics'] = [
  { id: 'mention', label: 'Mentions', hint: 'Someone @mentions you.', email: 'now', offers: ['now', 'digest', 'off'], own: false, inbox: true },
  { id: 'signed', label: 'Signatures', hint: 'A recipient signs or declines.', email: 'digest', offers: ['now', 'digest', 'off'], own: true, inbox: true },
  { id: 'assigned', label: 'Assignments', hint: 'Work is handed to you.', email: 'now', offers: ['now', 'digest', 'off'], own: true, inbox: true },
  { id: 'expiring', label: 'Expiring documents', hint: 'A document is about to expire unsigned.', email: 'off', offers: ['now', 'digest', 'off'], own: true, inbox: false },
];

function usePreviewFeed(): NotificationFeed<Notice> {
  const [rows, setRows] = useState(NOTICES);
  const now = () => new Date().toISOString();
  return {
    rows,
    failed: false,
    unread: rows.filter(row => !row.readAt).length,
    load: () => {},
    markRead: ids => setRows(all => all.map(row => (!ids || ids.includes(row.id) ? { ...row, readAt: row.readAt ?? now() } : row))),
    clear: ids => setRows(all => (ids ? all.filter(row => !ids.includes(row.id)) : [])),
  };
}

function usePreviewSettings(): NotificationEmailSettings {
  // `?nomail` previews a server that sends no email (Cape's): no email column, the in-app and Desktop rows only.
  const [preferences, setPreferences] = useState<EmailPreferences>(() => ({ mail: !new URLSearchParams(window.location.search).has('nomail'), topics: TOPICS, digest: { value: 'daily', options: [{ value: 'daily', label: 'Every day' }, { value: 'weekdays', label: 'Weekdays' }, { value: 'off', label: 'Off' }] } }));
  const topics = (fn: (topic: EmailPreferences['topics'][number]) => EmailPreferences['topics'][number]) => setPreferences(p => ({ ...p, topics: p.topics.map(fn) }));
  return {
    preferences,
    failed: false,
    saving: false,
    load: () => {},
    change: change => topics(t => (t.id in change ? { ...t, email: change[t.id] as EmailWhen, own: true } : t)),
    pauseAll: () => topics(t => ({ ...t, email: 'off' })),
    setInbox: (id, on) => topics(t => (t.id === id ? { ...t, inbox: on } : t)),
    setDigest: value => setPreferences(p => ({ ...p, digest: p.digest && { ...p.digest, value } })),
  };
}

/** The suite's one bell, where every product draws it: the rail head (its panel flies out to the right) and the phone
 * bar (it drops below; under 600px it is a full-width sheet). */
function PreviewBell({ placement, feed, email }: { placement: 'rail' | 'bar'; feed: NotificationFeed<Notice>; email: NotificationEmailSettings }) {
  const inRail = placement === 'rail';
  return <NotificationBell feed={feed} email={email}
    toItem={row => ({ ...row, title: row.who ? <><strong>{row.who}</strong> {row.what}</> : row.what, label: row.who ? `${row.who} ${row.what}` : row.what, actor: row.who ? { name: row.who } : null, icon: <Icon name={row.icon} size={14} /> })}
    onOpen={item => toast(`Opens ${item.context} in the product.`)}
    desktop={{ toNotice: row => ({ title: row.who ? `${row.who} ${row.what}` : row.what, tag: `preview-${row.id}` }) }}
    side={inRail ? 'right' : 'bottom'} align={inRail ? 'start' : 'end'} triggerClassName={inRail ? 'fx-rail-icon-btn' : 'fx-menu-btn'}
    emptyHint="Signatures, mentions, assignments and expiring documents land here." />;
}

/** Only the two structural shell classes are authored here, as the acceptance brief requires.
 * All visible UI is a library component or a shipped identity asset in its slot. */
export function AcceptanceShell({ slug, children }: { slug: AcceptanceSlug; children: ReactNode }) {
  const screen = ACCEPTANCE_SCREENS.find(item => item.slug === slug)!;
  const product = PRODUCTS.find(item => item.id === screen.product)!;
  const [help, setHelp] = useState(false);
  const feed = usePreviewFeed();
  const settings = usePreviewSettings();
  useLayoutEffect(() => {
    const root = document.documentElement;
    const previous = { product: root.dataset.product, den: root.dataset.den };
    root.dataset.product = product.id;
    root.dataset.den = 'v9';
    return () => {
      if (previous.product === undefined) delete root.dataset.product; else root.dataset.product = previous.product;
      if (previous.den === undefined) delete root.dataset.den; else root.dataset.den = previous.den;
    };
  }, [product.id]);
  const nav = [...NAV[product.id]!];
  if (slug === 'pampas-results') nav.push(['Customer experience survey Q3', [['Build', 'hammer', 'b'], ['Logic', 'split', 'l'], ['Responses', 'inbox', 'r', 132], ['Summary', 'chart-column', 'u', undefined, 'pampas-results'], ['Share', 'share-2', 'h'], ['Destinations', 'send', 'd'], ['Versions', 'history', 'v', 'v1']]]);
  const active = slug === 'corsac-builder' ? 'corsac-documents' : slug === 'arctic-meeting-transcript' ? 'arctic-meeting-summary' : slug;
  const groups: RailGroup[] = nav.map(([label, rows]) => ({ label: label || undefined, items: rows.map(([name, icon, key, badge, target]) => ({ label: name, icon: <Icon name={icon} />, key, badge, active: PART_TWO_NAV[slug] ? name === PART_TWO_NAV[slug] : target === active, href: target ? `/acceptance/${target}` : PART_TWO_NAV[slug] === name ? `/acceptance/${slug}` : `/acceptance/${slug}?preview=${encodeURIComponent(name)}` })) }));
  const clients = product.id === 'library' ? clientsOf(slug) : null;
  if (clients) groups.push(clients.group);
  const destinations = [...groups.filter(group => group !== clients?.group).flatMap(group => group.items), ...(clients?.destinations ?? [])];
  const [name, email, role] = accounts[product.id]!;
  const lockup = markUrl(product.fox, 'on-dark', true);
  const light = markUrl(product.fox, 'on-light', true);
  const head = markUrl(product.fox, 'head', true);
  const links = PRODUCTS.map(p => ({ id: p.id, name: `${p.name} ${p.descriptor}`, tagline: '', href: `#/acceptance/${ACCEPTANCE_SCREENS.find(s => s.product === p.id)!.slug}`, current: p.id === product.id, mark: p.name[0]!, color: 'var(--fx-muted)' }));
  return <>
    <Sheets product={product.id} />
    <div className="fx-shell">
      <Rail label={`${product.name} navigation`} storageKey={`acceptance:${product.id}:rail`} width={{ min: 200, max: 360, initial: 248 }} goKeys skipTo="#acceptance-content" pinnable={false}
        brand={{ href: `/acceptance/${slug}`, name: `${product.name} ${product.descriptor}`, lockup: <span className="fx-rail-lockup"><span role="img" aria-label={`${product.name} ${product.descriptor}`}><img src={lockup} alt="" width={188} height={26} /></span><img src={byline} alt="" width={72} height={13} className="fx-rail-byline" /></span>, lockupOnLight: <img src={light} alt="" width={188} height={26} />, mark: <img src={head} alt="" width={28} height={28} />, topbarMark: <img src={light} alt="" width={154} height={24} /> }}
        beforeNav={({ collapsed }) => !collapsed && <>
          <AppSwitcher app={product.id} links={links} />
          <PaletteTrigger label={`Search ${searchWords[product.id]}`} />
        </>}
        groups={groups}
        headExtra={<PreviewBell placement="rail" feed={feed} email={settings} />}
        topbarExtra={<PreviewBell placement="bar" feed={feed} email={settings} />}
        footerExtra={({ collapsed }) => <>
          {product.id === 'recall' && !collapsed && <MachineLine by="Notetaker joins all meetings">Auto-join is on · Google Calendar</MachineLine>}
          {product.id === 'fennec' && !collapsed && <Button variant="ghost" onClick={() => toast('Ask Copilot is outside this acceptance preview.')}><Icon name="sparkles" />Ask Copilot<Kbd keys={['mod', 'J']} /></Button>}
          <Button variant="ghost" onClick={() => toast('Bug reports from this acceptance preview stay in the preview.')}><Icon name="bug" />{!collapsed && 'Report a bug'}</Button>
          {product.id === 'cape' && !collapsed && <Button variant="ghost" onClick={() => toast('This acceptance preview uses reduced motion for comparison captures.')}><Icon name="toggle-left" />Calm display</Button>}
        </>}
        account={{ name, email, role, signOutAction: () => { toast('This acceptance preview has no signed-in session.'); } }} fox />
      <main className="fx-shell-main" id="acceptance-content" tabIndex={-1}>
        <TopBar crumbs={CRUMBS[slug].map((label, index, all) => ({ label, ...(index === 0 && all.length > 1 ? { href: `/acceptance/${product.id === 'pampas' ? 'pampas-forms' : product.id === 'corsac' ? 'corsac-documents' : slug}` } : {}) }))}
          sync={product.id === 'recall' ? <SyncState tone="saved">Synced just now</SyncState> : slug === 'corsac-builder' ? <SyncState tone="saved" at="11:43" /> : product.id === 'cape' && slug !== 'cape-call' ? <SyncState tone="live">1 call live</SyncState> : undefined}
          status={slug === 'pampas-results' ? <Chip tone="success" size="sm" icon={<Icon name="check-circle" size={12} />}>Published v1</Chip> : undefined}
          actions={<><Help about={<p>{screen.title}, rebuilt with the den library. Figures and records are fixed to the lab's recorded instant.</p>} shortcuts={[]} docs={null} open={help} onOpenChange={setHelp} /></>} />
        {children}
      </main>
    </div>
    <SuiteKeys destinations={destinations} navigate={navigate} onHelp={() => setHelp(true)} app={product.id as AppId} />
  </>;
}
