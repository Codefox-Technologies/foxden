import { useState, type ReactNode, type CSSProperties } from 'react';
import { FactsStrip } from '@brand/react/FactsStrip';
import { Prose, ReadingColumn } from '@brand/react/Reading';
import { RailSearch } from '@brand/react/RailSearch';
import { PdfCrop, PdfPages, PdfThumbnails, type PdfDocument, type PdfPageLoader } from '@brand/react/PdfPages';
import { CodeBlock } from '@brand/react/CodeBlock';
import { Table, THead, TBody, Tr, Th, Td } from '@brand/react/Table';
import { HeadBand, SectionHead, ScopeLine } from '@brand/react/Frame';
import { PageHeader } from '@brand/react/feedback';
import { Button, Chip } from '@brand/react/controls';
import { Person } from '@brand/react/Avatar';
import { Icon } from '@brand/react/icons';
import { Force, InUse, Page, Section, Specimen } from '../kit';
import { markUrl } from '../products';
import type { PageProps } from './index';

const nda: PdfDocument = { id: 'lumenworks-nda', pages: [{ width: 600, height: 800 }, { width: 600, height: 800 }] };
const handover: PdfDocument = { id: 'delivery-handover', pages: [{ width: 800, height: 600 }, { width: 600, height: 800 }, { width: 800, height: 600 }] };
/** Deliberately generated preview pages. The port reads the worn roles and
 * paints a local canvas, so no network request or pdfjs worker is needed. */
function sampleLoader(document: PdfDocument, heading: string): PdfPageLoader {
  return index => ({ ...document.pages[index], render(canvas, scale) {
    let timer: ReturnType<typeof setTimeout>;
    let reject: (error: Error) => void;
    const promise = new Promise<void>((resolve, fail) => {
      reject = fail;
      timer = setTimeout(() => {
        const context = canvas.getContext('2d');
        if (!context) { fail(new Error('Canvas unavailable')); return; }
        const css = getComputedStyle(window.document.documentElement);
        const role = (name: string) => css.getPropertyValue(name).trim();
        const size = document.pages[index];
        context.scale(scale, scale);
        context.fillStyle = role('--fx-surface'); context.fillRect(0, 0, size.width, size.height);
        context.fillStyle = role('--fx-accent-ink'); context.font = '600 24px "Source Sans 3", sans-serif';
        context.fillText(heading, 48, 72);
        context.fillStyle = role('--fx-muted'); context.font = '400 13px "Source Sans 3", sans-serif';
        context.fillText(`Preview document · Page ${index + 1} · 15 October 2026`, 48, 102);
        context.fillStyle = role('--fx-ink'); context.font = '600 18px "Source Sans 3", sans-serif';
        context.fillText(index === 0 ? 'Purpose and responsibilities' : 'Agreement and signatures', 48, 160);
        context.font = '400 15px "Source Sans 3", sans-serif';
        const lines = index === 0 ? ['Lumenworks and Northwind will share the information', 'needed to prepare the proposed delivery programme.', '', 'Each party will keep the other’s information confidential', 'and use it only for the work described in this agreement.', '', 'Contact Dana Whitfield before sharing this document.'] : ['The parties confirm that they have read this agreement.', 'A signed copy will be available to both parties.', '', 'Priya Raman', 'Signed on 15 October 2026', '', 'Marcus Ellery', 'Awaiting signature'];
        lines.forEach((line, i) => context.fillText(line, 48, 202 + i * 28));
        context.strokeStyle = role('--fx-line-strong'); context.beginPath(); context.moveTo(48, size.height - 72); context.lineTo(size.width - 48, size.height - 72); context.stroke();
        context.fillStyle = role('--fx-muted'); context.font = '400 12px "Source Sans 3", sans-serif';
        context.fillText('Showroom example, no legal effect', 48, size.height - 48);
        resolve();
      }, 350);
    });
    return { promise, cancel() { clearTimeout(timer); reject(new Error('Cancelled')); } };
  } });
}
const loadNda = sampleLoader(nda, 'Mutual NDA, Lumenworks');
const loadHandover = sampleLoader(handover, 'Northwind handover');
const loadFailure: PdfPageLoader = async () => { throw new Error('Preview failure'); };
const loadPending: PdfPageLoader = () => new Promise(() => {});

const facts = [
  { label: 'Status', value: 'Ended', sub: 'Resolved' },
  { label: 'Duration', value: '6:14' },
  { label: 'Agent', value: <Person name="Priya Shah" size="sm" /> },
  { label: 'Direction', value: 'Inbound' },
  { label: 'Line', value: '+44 20 3884 1200', mono: true },
  { label: 'Caller', value: 'Marcus Webb', href: '#caller-history', sub: '+44 7700 900412' },
];
function RailGround({ children, collapsed = false, narrow = false }: { children: ReactNode; collapsed?: boolean; narrow?: boolean }) {
  return <div className="fx-rail" style={{ display: 'block', position: 'static', height: 'auto', width: '100%', maxWidth: collapsed ? 72 : narrow ? 200 : 248, padding: collapsed ? 14 : 12, boxSizing: 'border-box', border: 0 }}>{children}</div>;
}
const compactPdf = { '--fx-pdf-viewport-height': '320px' } as CSSProperties;
/** Page 2's names and their lines, in the sample's own page units. */
const signatures = { x: 32, y: 262, width: 536, height: 156 };
function RailDemo() {
  const [value, setValue] = useState('');
  const [palette, setPalette] = useState(false);
  return <div style={{ display: 'grid', gap: 12 }}><RailGround><RailSearch label="Search calls" value={value} onValueChange={setValue} onOpenPalette={() => setPalette(true)} /></RailGround><output className="fx-connect-meta">{palette ? 'The command palette was requested.' : value ? `Searching calls for “${value}”.` : 'Type a caller or a number.'}</output></div>;
}
function StripDemo() {
  const [page, setPage] = useState(1);
  return <div style={{ display: 'grid', gap: 12 }}><PdfThumbnails document={nda} loadPage={loadNda} label="Mutual NDA, Lumenworks" page={page} onPageChange={setPage} detail={number => number === 2 ? '2 fields' : 'No fields'} /><output className="fx-connect-meta">Page {page} is on the canvas.</output></div>;
}
function PdfDemo() {
  const [page, setPage] = useState(1), [zoom, setZoom] = useState(1);
  return <PdfPages document={nda} loadPage={loadNda} label="Mutual NDA, Lumenworks" page={page} onPageChange={setPage} zoom={zoom} onZoomChange={setZoom} />;
}
export function PagesKitPage({ product, v9 }: PageProps) {
  return <Page title="Page furniture" lede="The facts above a record, the measure of a page, and the tools beside it.">
    <InUse>
      <Section title="A record to read" lede="Running Objections from the reference Library screen, with the reading column and its page facts composed from library parts.">
        <Specimen caption="Sales, version 5" wide><div id="record-example" style={{ display: 'grid', gap: 24 }}>
          <HeadBand composition="record"><PageHeader title="Running Objections" description="What prospects push back on, and what they keep asking for" /><ScopeLine icon={<Icon name="file" size={14} />} scope="Sales">in Running objections, version 5 of 5</ScopeLine>
          <FactsStrip items={[{ label: 'Versions', value: '5 saved states' }, { label: 'Updated', value: '30 Oct 2026', sub: '14:04 UTC' }, { label: 'Evidence period', value: '3 August to 30 October' }, { label: 'Source', value: 'Meetings, calls and lead notes' }]} /></HeadBand>
          <ReadingColumn contents={[{ id: 'objections-evidence', label: 'What the evidence says' }, { id: 'objections-week', label: 'This week' }, { id: 'objections-happy', label: 'Happy with what we have' }]} aside={<Chip tone="neutral">Version 5</Chip>}>
            <Prose><p>Quotes marked <em>(summary)</em> come from a meeting or call summary, not the words as spoken.</p><h2 id="objections-evidence">What the evidence says</h2><p>From 3 August to 30 October, 26 companies gave us 44 recorded objections or requests. 15 come from Arctic meeting transcripts, 21 from Fennec call transcripts and 8 from lead notes and disqualify reasons. 41 of the 44 are the prospect’s own words. The other three are summaries and are marked as such.</p><h2 id="objections-week">This week</h2><p><strong>The most common answers were “happy with what we have” and “not now”, not “we build in-house”.</strong> Four companies said each. Only one new company, Fabrikam Interiors, said it builds its own: “Our developers are writing something for this in-house.” In-house is still the largest theme overall, at 9 companies.</p><h2 id="objections-happy">Happy with what we have</h2><p><strong>This answer grew by three, to 7 companies.</strong> Most were short cold calls. Northwind Glazing: “we have this covered for now.” Contoso Packaging: “the tool we use already gives us those reports.”</p></Prose>
          </ReadingColumn>
          <SectionHead title="Source record" aside="Reference lab data, reproduced for the showroom" />
        </div></Specimen>
      </Section>
    </InUse>
    <Section title="FactsStrip" lede="A record's key facts as a band under its title, such as a call's line, caller and duration. An urgent fact carries its own words, and a value someone could dial or paste, such as the line, is mono.">
      <Specimen caption="Support line, 11:21" wide><HeadBand composition="record"><PageHeader title="Support line" description="Thursday 15 October 2026 · 11:21 · Northwind Outdoor" /><FactsStrip items={facts} /></HeadBand></Specimen>
      <div className="sr-grid-2">
        <Specimen caption="Attention and action both carry words"><FactsStrip items={[{ label: 'Signatures', value: '1 of 2', sub: 'Marcus has viewed the document', tone: 'attention' }, { label: 'Delivery', value: 'Address refused', sub: 'Check the recipient’s email', tone: 'urgent' }]} /></Specimen>
        <Specimen caption="Long values and missing data at 280px"><div style={{ width: '100%', maxWidth: 280 }}><FactsStrip items={[{ label: 'Organisation', value: 'Acme Logistics, Southern Africa', sub: 'Contract renewal for the distribution team' }, { label: 'Reference', value: null }, { label: 'Owner', value: <Person name="Dana Whitfield" size="sm" /> }]} /></div></Specimen>
      </div>
      <div className="sr-grid-3">{['hover', 'focus', 'pressed'].map((state, index) => <Specimen key={state} caption={`Record link, ${state}`}><Force state={state}><FactsStrip items={[{ label: ['Customer', 'Document', 'Queue'][index], value: ['Northwind Outdoor', 'Delivery agreement', 'Support line'][index], href: '#record-example' }]} /></Force></Specimen>)}</div>
      <Specimen caption="No supplied facts"><FactsStrip items={[]} /></Specimen>
    </Section>
    <Section title="ReadingColumn" lede="Keeps long text to a comfortable measure, with its contents beside it. On a narrow screen the contents move above the text.">
      <Specimen caption="Help with page contents" wide><ReadingColumn contents={[{ id: 'reading-sharing', label: 'Sharing a page' }, { id: 'reading-versions', label: 'Saved versions' }]}><Prose><h2 id="reading-sharing">Sharing a page</h2><p>Choose who can open the page before you add it to a room. People named on the page keep their access when its sharing changes.</p><h2 id="reading-versions">Saved versions</h2><p>A version preserves the page as it was saved. Compare two versions to see the text that changed between them.</p></Prose></ReadingColumn></Specimen>
      <div className="sr-grid-2"><Specimen caption="Reading without a side column"><ReadingColumn><Prose><h2>Prepare a handover</h2><p>Record the agreed delivery date and the person responsible for confirming it. Link the call so the next agent can hear what was agreed.</p></Prose></ReadingColumn></Specimen><Specimen caption="Contents and a long heading at 320px"><div style={{ width: '100%', maxWidth: 320 }}><ReadingColumn contents={[{ id: 'reading-narrow', label: 'What happens after both parties have signed' }]}><Prose><h2 id="reading-narrow">What happens after both parties have signed</h2><p>The completed copy and its evidence trail become available from the document.</p></Prose></ReadingColumn></div></Specimen></div>
    </Section>
    <Section title="Prose" lede="Plain HTML from markdown, with headings, lists, quotations, code, tables, figures and footnotes. CodeBlock and Table keep their own component registers.">
      <Specimen caption="Plain HTML, including a footnote" wide><Prose>
        <h1>Reading a call handover</h1><p>The record joins the caller’s request to the next action.<sup><a href="#pages-footnote" id="pages-footnote-ref" role="doc-noteref">1</a></sup></p>
        <h2>Before the next call</h2><ul><li>Confirm the courier ticket is still open.</li><li>Read the latest reply.<ol><li>Check the revised delivery date.</li><li>Note who agreed to contact Marcus.</li></ol></li></ul>
        <blockquote><p>“I need the boots before I leave on Saturday.”</p></blockquote>
        <h3>Keep the reference</h3><p>Use <code>NW-48177</code> when asking the courier for an update.</p><pre tabIndex={0} aria-label="Plain text handover"><code>{'Order: NW-48177\nNext action: confirm Friday delivery'}</code></pre>
        <table tabIndex={0}><caption>Delivery commitments</caption><thead><tr><th>Commitment</th><th>Owner</th></tr></thead><tbody><tr><td>Confirm the revised date</td><td>Priya Shah</td></tr><tr><td>Send the tracking update</td><td>Support team</td></tr></tbody></table>
        <figure><img src={markUrl(product.fox, 'head', v9)} alt={`${product.name} product mark`} width={96} height={96} /><figcaption>The worn product’s mark, with a caption below the image.</figcaption></figure>
        <section data-footnotes role="doc-endnotes"><h3>Notes</h3><ol><li id="pages-footnote">The handover is a summary. The recording preserves the caller’s words. <a href="#pages-footnote-ref" role="doc-backlink" aria-label="Back to reference 1">Back to text</a></li></ol></section>
      </Prose></Specimen>
      <div className="sr-grid-2"><Specimen caption="Library components inside prose"><Prose><h2>A repeatable handover</h2><CodeBlock label="Handover template" code={'Customer: Northwind Outdoor\nOwner: Priya Shah\nDue: Friday'} /><Table caption="Review status"><THead><Tr><Th>Record</Th><Th>Review</Th></Tr></THead><TBody><Tr><Td>Support line</Td><Td>Checked by Priya</Td></Tr></TBody></Table></Prose></Specimen><Specimen caption="A long link and code at 280px"><div style={{ width: '100%', maxWidth: 280 }}><Prose><h2>Keep the evidence together</h2><p><a href="#record-example">northwind.example/delivery-programme/November-confirmation-and-handover</a></p><p>Reference <code>northwind_delivery_confirmation_2026_11_02</code> in the next note.</p></Prose></div></Specimen></div>
    </Section>
    <Section title="RailSearch" lede="The search field at the top of the rail, which opens the command palette. It shrinks to a key hint when the rail folds.">
      <div className="sr-grid"><Specimen caption="Controlled search"><RailDemo /></Specimen><Specimen caption="Collapsed icon, opens the palette"><RailGround collapsed><RailSearch collapsed label="Search pages" /></RailGround></Specimen><Specimen caption="Uncontrolled, with form reset"><form style={{ display: 'grid', gap: 12 }}><RailGround><RailSearch name="search" label="Search documents" defaultValue="Lumenworks" /></RailGround><Button type="reset">Reset search</Button></form></Specimen></div>
      <div className="sr-grid">{['hover', 'focus', 'pressed'].map(state => <Specimen key={state} caption={`Palette hint, ${state}`}><RailGround><Force state={state} target="button"><RailSearch label={`Search ${state === 'hover' ? 'calls' : state === 'focus' ? 'meetings' : 'pages'}`} /></Force></RailGround></Specimen>)}</div>
      <div className="sr-grid"><Specimen caption="Disabled"><RailGround><RailSearch label="Search unavailable" disabled /></RailGround></Specimen><Specimen caption="Read only"><RailGround><RailSearch label="Saved search" defaultValue="Northwind Outdoor" readOnly /></RailGround></Specimen><Specimen caption="Narrow rail, 200px"><RailGround narrow><RailSearch label="Search conversations across every customer team" /></RailGround></Specimen></div>
    </Section>
    <Section title="PdfPages" lede="Shows a PDF's pages for reading and checking, with fit, zoom and page controls. Pages paint as you reach them.">
      <Specimen caption="Controlled page and zoom, with wide-screen thumbnails" wide><PdfDemo /></Specimen>
      <div className="sr-grid"><Specimen caption="Mixed orientations, uncontrolled values"><PdfPages style={compactPdf} document={handover} loadPage={loadHandover} label="Northwind delivery handover" defaultPage={2} defaultZoom={0.75} /></Specimen></div>
      <div className="sr-grid"><Specimen caption="Fit width in a 320px frame"><div style={{ width: '100%', maxWidth: 320 }}><PdfPages style={compactPdf} document={nda} loadPage={loadNda} label="Signature pages" thumbnails={false} /></div></Specimen><Specimen caption="Loading each page"><PdfPages style={compactPdf} document={nda} loadPage={loadPending} label="Loading document example" thumbnails={false} /></Specimen></div>
      <div className="sr-grid"><Specimen caption="Loading document metadata"><PdfPages style={compactPdf} document={null} loadPage={loadNda} label="Delivery terms" /></Specimen><Specimen caption="Document load failed"><PdfPages style={compactPdf} document={null} loadPage={loadNda} label="Archived agreement" error="The archived agreement could not be loaded." onRetry={() => {}} /></Specimen><Specimen caption="Empty PDF"><PdfPages style={compactPdf} document={{ id: 'empty', pages: [] }} loadPage={loadNda} label="Blank export" /></Specimen></div>
      <div className="sr-grid"><Specimen caption="Single page"><PdfPages style={compactPdf} document={{ id: 'single', pages: [nda.pages[0]] }} loadPage={loadNda} label="Confidentiality agreement" thumbnails={false} /></Specimen><Specimen caption="Page failure with a retry"><PdfPages style={compactPdf} document={{ id: 'failed', pages: [nda.pages[0]] }} loadPage={loadFailure} label="Unavailable scan" thumbnails={false} /></Specimen></div>
      <div className="sr-grid">{['hover', 'focus', 'pressed'].map(state => <Specimen key={state} caption={`Next page control, ${state}`}><Force state={state} target={'button[aria-label="Next page"]'}><PdfPages style={compactPdf} document={nda} loadPage={loadNda} label={`Document controls, ${state}`} thumbnails={false} /></Force></Specimen>)}</div>
      <div className="sr-grid"><Specimen caption="Flow: the pages are the surface, in the page's own scroll (Corsac's builder and signing ceremony), with no toolbar, thumbnails or inner scroll region"><div style={{ width: '100%', maxWidth: 360 }}><PdfPages flow document={nda} loadPage={loadNda} label="Mutual NDA, Lumenworks" /></div></Specimen></div>
    </Section>
    <Section title="PdfCrop" lede="Shows one part of one page, such as the signature block beside a record. The part is set in the page's own units, so it stays the same part at any width, and a screen reader hears the page and what the part shows.">
      <div className="sr-grid"><Specimen caption="The signature block of page 2"><PdfCrop document={nda} loadPage={loadNda} page={2} region={signatures} label="the signature block: Priya Raman has signed, Marcus Ellery has not" /></Specimen><Specimen caption="The same region at 240px"><div style={{ width: '100%', maxWidth: 240 }}><PdfCrop document={nda} loadPage={loadNda} page={2} region={signatures} label="the signature block, narrow" /></div></Specimen><Specimen caption="While the document loads"><PdfCrop document={null} loadPage={loadNda} page={2} region={signatures} label="the signature block, loading" /></Specimen></div>
    </Section>
    <Section title="PdfThumbnails" lede="A document's page strip on its own, beside a canvas the product draws, such as a builder's page. It marks the current page and can say something under each page in the product's words. The arrow keys move along it; Enter or a click chooses a page.">
      <div className="sr-grid"><Specimen caption="Controlled, with a line under each page"><StripDemo /></Specimen><Specimen caption="Uncontrolled, mixed orientations"><div><PdfThumbnails document={handover} loadPage={loadHandover} label="Northwind delivery handover" defaultPage={2} /></div></Specimen>{['hover', 'focus'].map(state => <Specimen key={state} caption={`A page, ${state}`}><Force state={state} target=".fx-pdf-thumbnail:not([aria-current])"><div><PdfThumbnails document={nda} loadPage={loadNda} label={`Signature pages, ${state}`} /></div></Force></Specimen>)}</div>
    </Section>
    <Section title="SignInScreen" lede="The shared sign-in card: the product's lockup, a single-sign-on entry when the instance has one, the password form, and a line for an error or a notice. It is a whole page with its own main landmark, so it is not drawn inside this one.">
      <Specimen caption="A whole page"><p className="sr-story">Render it as the sign-in route's page. Under Codefox Admin the direct Google and Microsoft doors go dark and the password stays.</p></Specimen>
      <Specimen caption="anchor=&quot;top&quot;"><p className="sr-story">A product whose way in is several of these screens (sign in, first boot, an invitation, a reset) hangs every card from one height, so the title stays on the same line whatever the card holds. Corsac does.</p></Specimen>
    </Section>
    <Section title="PhoneSign" lede="The phone leg of a signing handoff: draw, then hand the image back. Its surface is a light CSS module in each product, passed in as classes so a dark canvas cannot flip it, and it is not drawn here.">
      <Specimen caption="A product's own surface"><p className="sr-story">The screen never learns what is being signed: it resolves the handoff code, takes the drawing and posts it back, and the desktop session decides what to do with it.</p></Specimen>
    </Section>
  </Page>;
}
