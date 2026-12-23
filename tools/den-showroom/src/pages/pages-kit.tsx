import { useState, type CSSProperties } from 'react';
import { FactsStrip } from '@brand/react/FactsStrip';
import { Prose } from '@brand/react/Reading';
import { PdfPages, type PdfDocument, type PdfPageLoader } from '@brand/react/PdfPages';
import { CodeBlock } from '@brand/react/CodeBlock';
import { Table, THead, TBody, Tr, Th, Td } from '@brand/react/Table';
import { HeadBand } from '@brand/react/Frame';
import { PageHeader } from '@brand/react/feedback';
import { Person } from '@brand/react/Avatar';
import { Force, Page, Section, Specimen } from '../kit';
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
const compactPdf = { '--fx-pdf-viewport-height': '320px' } as CSSProperties;
function PdfDemo() {
  const [page, setPage] = useState(1), [zoom, setZoom] = useState(1);
  return <PdfPages document={nda} loadPage={loadNda} label="Mutual NDA, Lumenworks" page={page} onPageChange={setPage} zoom={zoom} onZoomChange={setZoom} />;
}
export function PagesKitPage({ product, v9 }: PageProps) {
  return <Page title="Page furniture" lede="The facts above a record, the measure of a page, and the tools beside it.">
    <Section title="FactsStrip" lede="A record's key facts as a band under its title, such as a call's line, caller and duration. An urgent fact carries its own words, and a value someone could dial or paste, such as the line, is mono.">
      <Specimen caption="Support line, 11:21" wide><HeadBand composition="record"><PageHeader title="Support line" description="Thursday 15 October 2026 · 11:21 · Northwind Outdoor" /><FactsStrip items={facts} /></HeadBand></Specimen>
      <div className="sr-grid-2">
        <Specimen caption="Attention and action both carry words"><FactsStrip items={[{ label: 'Signatures', value: '1 of 2', sub: 'Marcus has viewed the document', tone: 'attention' }, { label: 'Delivery', value: 'Address refused', sub: 'Check the recipient’s email', tone: 'urgent' }]} /></Specimen>
        <Specimen caption="Long values and missing data at 280px"><div style={{ width: '100%', maxWidth: 280 }}><FactsStrip items={[{ label: 'Organisation', value: 'Acme Logistics, Southern Africa', sub: 'Contract renewal for the distribution team' }, { label: 'Reference', value: null }, { label: 'Owner', value: <Person name="Dana Whitfield" size="sm" /> }]} /></div></Specimen>
      </div>
      <div className="sr-grid-3">{['hover', 'focus', 'pressed'].map((state, index) => <Specimen key={state} caption={`Record link, ${state}`}><Force state={state}><FactsStrip items={[{ label: ['Customer', 'Document', 'Queue'][index], value: ['Northwind Outdoor', 'Delivery agreement', 'Support line'][index], href: '#record-example' }]} /></Force></Specimen>)}</div>
      <Specimen caption="No supplied facts"><FactsStrip items={[]} /></Specimen>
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
    <Section title="PdfPages" lede="Shows a PDF's pages for reading and checking, with fit, zoom and page controls. Pages paint as you reach them.">
      <Specimen caption="Controlled page and zoom, with wide-screen thumbnails" wide><PdfDemo /></Specimen>
      <div className="sr-grid"><Specimen caption="Mixed orientations, uncontrolled values"><PdfPages style={compactPdf} document={handover} loadPage={loadHandover} label="Northwind delivery handover" defaultPage={2} defaultZoom={0.75} /></Specimen></div>
      <div className="sr-grid"><Specimen caption="Fit width in a 320px frame"><div style={{ width: '100%', maxWidth: 320 }}><PdfPages style={compactPdf} document={nda} loadPage={loadNda} label="Signature pages" thumbnails={false} /></div></Specimen><Specimen caption="Loading each page"><PdfPages style={compactPdf} document={nda} loadPage={loadPending} label="Loading document example" thumbnails={false} /></Specimen></div>
      <div className="sr-grid"><Specimen caption="Loading document metadata"><PdfPages style={compactPdf} document={null} loadPage={loadNda} label="Delivery terms" /></Specimen><Specimen caption="Document load failed"><PdfPages style={compactPdf} document={null} loadPage={loadNda} label="Archived agreement" error="The archived agreement could not be loaded." onRetry={() => {}} /></Specimen><Specimen caption="Empty PDF"><PdfPages style={compactPdf} document={{ id: 'empty', pages: [] }} loadPage={loadNda} label="Blank export" /></Specimen></div>
      <div className="sr-grid"><Specimen caption="Single page"><PdfPages style={compactPdf} document={{ id: 'single', pages: [nda.pages[0]] }} loadPage={loadNda} label="Confidentiality agreement" thumbnails={false} /></Specimen><Specimen caption="Page failure with a retry"><PdfPages style={compactPdf} document={{ id: 'failed', pages: [nda.pages[0]] }} loadPage={loadFailure} label="Unavailable scan" thumbnails={false} /></Specimen></div>
      <div className="sr-grid">{['hover', 'focus', 'pressed'].map(state => <Specimen key={state} caption={`Next page control, ${state}`}><Force state={state} target={'button[aria-label="Next page"]'}><PdfPages style={compactPdf} document={nda} loadPage={loadNda} label={`Document controls, ${state}`} thumbnails={false} /></Force></Specimen>)}</div>
      <div className="sr-grid"><Specimen caption="Flow: the pages are the surface, in the page's own scroll (Corsac's builder and signing ceremony), with no toolbar, thumbnails or inner scroll region"><div style={{ width: '100%', maxWidth: 360 }}><PdfPages flow document={nda} loadPage={loadNda} label="Mutual NDA, Lumenworks" /></div></Specimen></div>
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
