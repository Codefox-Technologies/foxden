/** The pending NDA. PdfPages owns the viewer; the stub paints only the lab's document content. */
import { Person } from '@brand/react/Avatar';
import { Button, Card, Chip, Select } from '@brand/react/controls';
import { CardBody, CardHeader, CardSep } from '@brand/react/Card';
import { PageHeader } from '@brand/react/feedback';
import { FactsStrip } from '@brand/react/FactsStrip';
import { Facts, HeadBand, ScopeLine, SettingsRow, SyncState } from '@brand/react/Frame';
import { Field } from '@brand/react/Form';
import { Input } from '@brand/react/inputs';
import { RowActions } from '@brand/react/RowActions';
import { Icon, type IconName } from '@brand/react/icons';
import { DetailLayout } from '@brand/react/Layouts';
import { Alert } from '@brand/react/Notice';
import { Steps } from '@brand/react/Navigation';
import { PdfCrop, type PdfDocument, type PdfPageLoader } from '@brand/react/PdfPages';
import { Timeline, TimelineEvent } from '@brand/react/Timeline';
import { toast } from '@brand/react/Toaster';
import data from './part-two-data.json';
import { LibraryGaps } from './gaps';

const document: PdfDocument = { id: 'doc_bFLVxyAwQmWLPObs', pages: [{ width: 595, height: 842 }, { width: 595, height: 842 }] };
const preview = (action: string) => toast(`${action} is outside this acceptance preview.`);
const loadPage: PdfPageLoader = index => ({ ...document.pages[index]!, async render(canvas, scale) {
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Canvas unavailable');
  const roles = getComputedStyle(window.document.documentElement);
  const role = (name: string) => roles.getPropertyValue(name).trim();
  context.scale(scale, scale);
  context.fillStyle = role('--fx-surface'); context.fillRect(0, 0, 595, 842);
  context.fillStyle = role('--fx-ink');
  // The lab only supplies page 2's signature block, so page 1 is explicitly a stub.
  if (index === 0) {
    context.font = '600 22px serif'; context.fillText('Mutual NDA, Lumenworks', 48, 72);
    context.font = '14px serif'; context.fillText('Page 1 is not supplied in the lab reference.', 48, 106);
    return;
  }
  const signature = new Image(); signature.src = `${import.meta.env.BASE_URL}acceptance/priya-signature.png`;
  await signature.decode();
  context.drawImage(signature, .18 * 595, .765 * 842, .22 * 595, .22 * 595 * signature.naturalHeight / signature.naturalWidth);
  context.font = '10px serif'; context.fillText('2026-10-15', .70 * 595, .795 * 842);
  context.strokeStyle = role('--fx-ink'); context.lineWidth = .7;
  for (const y of [.826, .936]) for (const [x, width] of [[.124, .34], [.66, .216]]) { context.beginPath(); context.moveTo(x! * 595, y * 842); context.lineTo((x! + width!) * 595, y * 842); context.stroke(); }
  context.fillStyle = role('--fx-muted'); context.font = '9px serif';
  context.fillText('Signature, Northwind Group', .124 * 595, .844 * 842);
  context.fillText('Signature, counterparty', .124 * 595, .954 * 842);
  // Empty signature fields are document artwork, not interactive signing controls, in Marcus's hue as the lab draws them.
  context.strokeStyle = role('--fx-person-jade-mark') || role('--fx-control-line'); context.fillStyle = role('--fx-person-jade-soft') || role('--fx-panel'); context.setLineDash([3, 3]);
  for (const [x, y, width, height] of [[.18, .87, .22, .06], [.70, .88, .12, .04]]) { context.fillRect(x! * 595, y! * 842, width! * 595, height! * 842); context.strokeRect(x! * 595, y! * 842, width! * 595, height! * 842); }
} });
const emails: Record<string, string> = { 'Priya Raman': 'p.raman@lumenworks.example', 'Marcus Ellery': 'm.ellery@northwind.example' };
const icons: Record<string, IconName> = { eye: 'eye', signature: 'signature', 'badge-check': 'badge-check', send: 'send', 'file-plus-2': 'file-plus-2' };
export function CorsacDocumentPending() {
  return <>
    <HeadBand composition="record"><PageHeader title="Mutual NDA, Lumenworks" state={<Chip tone="info" icon={<Icon name="send" />}>Out for signature</Chip>} description="Signing in parallel · 2 pages, 4 fields" actions={<><Button onClick={() => preview('Download original')}><Icon name="download" />Download original</Button><RowActions label="More document actions" actions={[{ label: 'Save as template', icon: <Icon name="layout-template" />, run: () => preview('Save as template') }, { label: 'Void', icon: <Icon name="ban" />, tone: 'danger', run: () => preview('Void') }]} /></>} />
      <FactsStrip items={[{ label: 'Owner', value: <Person name="Dana Whitfield" hue="azure" size="xs" /> }, { label: 'Sent', value: '15 Oct 2026, 11:42' }, { label: 'Signatures', value: '1 of 2', sub: 'Priya signed 11:42' }, { label: 'Waiting on', value: <Person name="Marcus Ellery" hue="jade" size="xs" />, sub: 'viewed 11:43, 2 fields to fill' }, { label: 'Audit trail', value: '12 events', sub: 'hash-chained' }]} />
    </HeadBand>
    <div className="acceptance-corsac-document-pending"><DetailLayout asideTitle="Document activity and sharing" asideTitleHidden main={<div className="acceptance-stack">
      <Card id="signers"><CardHeader title="Signers" count={2} ruled actions={<Chip icon={<Icon name="users" />}>In parallel</Chip>} />{data.signers.map((signer, index) => <section key={signer.n} aria-label={signer.n}>
        {index > 0 && <CardSep />}<CardHeader title={<Person name={signer.n} detail={emails[signer.n]} hue={index ? 'jade' : 'bronze'} size="md" />} actions={<><Chip size="sm">Signer {signer.idx}</Chip><Chip tone={signer.wait ? 'info' : 'success'} size="sm" icon={<Icon name={signer.wait ? 'eye' : 'check-circle'} />}>{signer.wait ? 'Viewed, not signed' : 'Complete'}</Chip>{signer.wait && <><Button size="sm" onClick={() => preview('Copy signing link')}><Icon name="link" />Copy link</Button><Button size="sm" variant="primary" onClick={() => preview('Resend invite')}><Icon name="mail" />Resend invite</Button></>}</>} />
        <CardBody><Steps aria-label={`${signer.n}'s signing progress`} items={signer.steps.map(([label, time]) => ({ label, description: time ? `15 Oct, ${time}` : 'Waiting for Marcus', status: time ? 'done' : 'current', icon: time ? undefined : <Icon name="pen-line" /> }))} />{signer.wait ? <Alert tone="info" size="sm" live="off" icon={<Icon name="mail" />}>{signer.note}</Alert> : <ScopeLine icon={<Icon name="fingerprint" />} scope={signer.note} />}</CardBody>
      </section>)}</Card>
      <div className="acceptance-signature-pair"><Card><CardHeader title="Document" /><CardBody><Facts items={[{ label: 'Created', value: '15 Oct 2026, 11:42' }, { label: 'Pages', value: 2 }, { label: 'Fields', value: '4 (2 filled)' }, { label: 'Signing', value: 'Parallel' }, { label: 'Expires', value: 'Never' }]} /></CardBody></Card>
        <Card><CardHeader title="Signature block" aside="Page 2" /><CardBody><PdfCrop document={document} loadPage={loadPage} page={2} region={{ x: 50, y: 610, width: 500, height: 210 }} label="the signature block: Priya Raman has signed and dated, Marcus Ellery's signature and date are still empty" /><ScopeLine scope={<Person name="Priya Raman" hue="bronze" size="xs" />}>signed and dated</ScopeLine><ScopeLine scope={<Person name="Marcus Ellery" hue="jade" size="xs" />}>2 fields to fill</ScopeLine></CardBody></Card>
      </div>
    </div>} aside={<>
      <Card id="activity"><CardHeader title="Activity" count={12} aside={<SyncState tone="saved" icon={<Icon name="shield-check" />}>Hash-chained audit trail</SyncState>} /><CardBody><Timeline order="descending" timeZone="Europe/London">{data.audit.map(([icon, tone, title, detail, at], index) => <TimelineEvent key={`${at}-${index}`} at={`2026-10-15T${at}+01:00`} offset={at} title={title!.replace(/<\/?b>/g, '')} icon={<Icon name={icons[icon!]!} />} tone={tone === 'ok' ? 'success' : 'neutral'}>{detail}</TimelineEvent>)}</Timeline></CardBody></Card>
      <Card><CardHeader title="Sharing" /><CardBody size="sm">
        <Field label="Who can see this" hint="You, your admins, and anyone named on it."><Select name="visibility" defaultValue="admins" onChange={() => preview('Changing who can see it')}><option value="admins">Share with admins only</option><option value="organisation">Everyone at Northwind Group</option></Select></Field>
      </CardBody><CardSep /><CardBody size="sm">
        <Field label="Shared with" hint="Not shared with anyone yet."><Input name="share" placeholder="Name or email address" trailing={<Button size="xs" variant="ghost" onClick={() => preview('Share')}>Share</Button>} /></Field>
      </CardBody><CardSep />
        <SettingsRow label="Link sharing" hint="Only people you add can open it." control={<Button size="sm" onClick={() => preview('Create link')}><Icon name="link" />Create link</Button>} />
      </Card>
    </>} />
      <LibraryGaps fixture="Page 1 is an explicit stub, and the audit supplies six of its stated 12 events with no hashes; none are invented." />
    </div>
  </>;
}
