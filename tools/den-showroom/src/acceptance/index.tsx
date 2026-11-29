import { useEffect } from 'react';
import { ConfirmProvider } from '@brand/react/Dialog';
import { Toaster, toast } from '@brand/react/Toaster';
import { NotFound } from '@brand/react/Notice';
import { AcceptanceShell } from './shell';
import { ACCEPTANCE_SCREENS } from './screens';
import { PampasForms, LibraryDocuments, CapeCalls } from './collections';
import { FennecOverview, PampasResults } from './overviews';
import { CorsacDocuments, CorsacBuilder } from './corsac';
import { ArcticSummary, ArcticTranscript } from './arctic';
import { CulpeoPeople } from './people';
import { CulpeoConversation } from './culpeo-conversation';
import { FennecOpportunities } from './fennec-opportunities';
import { ArcticCalendar } from './arctic-calendar';
import { LibraryDocument } from './library-document';
import { CapeCall } from './cape-call';
import { CorsacDocumentPending } from './corsac-document-pending';
import '../acceptance.css';

const BODIES = {
  'fennec-overview': FennecOverview,
  'pampas-forms': PampasForms,
  'pampas-results': PampasResults,
  'corsac-documents': CorsacDocuments,
  'corsac-builder': CorsacBuilder,
  'library-documents': LibraryDocuments,
  'cape-calls': CapeCalls,
  'culpeo-people': CulpeoPeople,
  'arctic-meeting-summary': ArcticSummary,
  'arctic-meeting-transcript': ArcticTranscript,
  'culpeo-conversation': CulpeoConversation,
  'fennec-opportunities': FennecOpportunities,
  'arctic-calendar': ArcticCalendar,
  'library-document': LibraryDocument,
  'cape-call': CapeCall,
  'corsac-document-pending': CorsacDocumentPending,
};

export function AcceptanceRoute({ pathname }: { pathname: string }) {
  useEffect(() => {
    const action = new URLSearchParams(pathname.split('?')[1]).get('preview');
    if (action) toast(`${action} is outside this acceptance preview.`);
  }, [pathname]);
  const slug = pathname.split('?')[0]!.slice('/acceptance/'.length);
  const screen = ACCEPTANCE_SCREENS.find(item => item.slug === slug);
  if (!screen) return <NotFound title="Acceptance screen not found" hint="Sixteen reference screens are available." links={[{ href: '#/acceptance', label: 'View acceptance screens' }]} />;
  const Body = BODIES[screen.slug];
  return <ConfirmProvider><AcceptanceShell key={screen.slug} slug={screen.slug}><Body /></AcceptanceShell><Toaster drawCheck /></ConfirmProvider>;
}
