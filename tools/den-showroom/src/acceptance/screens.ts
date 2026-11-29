/** The sixteen lab compositions. Shared by the index and capture script. */
export const ACCEPTANCE_SCREENS = [
  { slug: 'fennec-overview', product: 'fennec', title: 'Fennec overview' },
  { slug: 'pampas-forms', product: 'pampas', title: 'Pampas forms' },
  { slug: 'pampas-results', product: 'pampas', title: 'Pampas results' },
  { slug: 'corsac-documents', product: 'corsac', title: 'Corsac documents' },
  { slug: 'corsac-builder', product: 'corsac', title: 'Corsac builder' },
  { slug: 'library-documents', product: 'library', title: 'Vulpes Sales space' },
  { slug: 'cape-calls', product: 'cape', title: 'Cape calls' },
  { slug: 'culpeo-people', product: 'communications', title: 'Culpeo people' },
  { slug: 'arctic-meeting-summary', product: 'recall', title: 'Arctic meeting summary' },
  { slug: 'arctic-meeting-transcript', product: 'recall', title: 'Arctic meeting transcript' },
  { slug: 'culpeo-conversation', product: 'communications', title: 'Culpeo conversation' },
  { slug: 'fennec-opportunities', product: 'fennec', title: 'Fennec opportunities' },
  { slug: 'arctic-calendar', product: 'recall', title: 'Arctic calendar' },
  { slug: 'library-document', product: 'library', title: 'Vulpes document' },
  { slug: 'cape-call', product: 'cape', title: 'Cape call' },
  { slug: 'corsac-document-pending', product: 'corsac', title: 'Corsac pending document' },
] as const;

export type AcceptanceSlug = typeof ACCEPTANCE_SCREENS[number]['slug'];
