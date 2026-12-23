// The portal's map, shared by the config (menus) and the theme (tabs, start page). A section is a folder of pages;
// an app is a folder under apps/. Icons are 24px line drawings (stroke, no fill), as the suite's screens draw them.

export const ICONS = {
  compass: '<circle cx="12" cy="12" r="10"/><path d="m16.24 7.76-2.12 6.36-6.36 2.12 2.12-6.36z"/>',
  grid: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/>',
  building: '<path d="M6 22V4a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v18Z"/><path d="M6 12H4a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2h2"/><path d="M18 9h2a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-2"/><path d="M10 6h4M10 10h4M10 14h4M10 18h4"/>',
  server: '<rect x="2" y="3" width="20" height="8" rx="2"/><rect x="2" y="13" width="20" height="8" rx="2"/><path d="M6 7h.01M6 17h.01"/>',
  plug: '<path d="M12 22v-5M9 8V2M15 8V2"/><path d="M18 8v5a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4V8Z"/>',
  layers: '<path d="M12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83Z"/><path d="m22 17.65-9.17 4.16a2 2 0 0 1-1.66 0L2 17.65"/><path d="m22 12.65-9.17 4.16a2 2 0 0 1-1.66 0L2 12.65"/>',
  book: '<path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z"/><path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z"/>',
  branch: '<path d="M6 3v12"/><circle cx="18" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M18 9a9 9 0 0 1-9 9"/>',
  arrow: '<path d="M5 12h14M13 6l6 6-6 6"/>',
  copy: '<rect x="8" y="8" width="13" height="13" rx="2"/><path d="M16 8V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h3"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
  sparkle: '<path d="M12 3v4M12 17v4M3 12h4M17 12h4M6.3 6.3l2.5 2.5M15.2 15.2l2.5 2.5M6.3 17.7l2.5-2.5M15.2 8.8l2.5-2.5"/>',
  link: '<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>',
};

export const SECTIONS = [
  { dir: 'get-started', text: 'Get started', icon: 'compass' },
  { dir: 'apps', text: 'Apps', icon: 'grid' },
  { dir: 'run-your-company', text: 'Run your company', icon: 'building' },
  { dir: 'self-host', text: 'Self-host', icon: 'server' },
  { dir: 'connect', text: 'Connect', icon: 'plug' },
  { dir: 'how-it-works', text: 'Inside Foxden', icon: 'layers' },
  { dir: 'reference', text: 'Reference', icon: 'book' },
  { dir: 'contribute', text: 'Contribute', icon: 'branch' },
  { dir: 'releases', text: 'Releases', icon: 'book' },
];

// Each app's mark and colour (packages/brand/dist/product-*.css: accent, and the lighter one dark screens use).
export const APPS = [
  { dir: 'fennec', name: 'Fennec', what: 'CRM: leads, opportunities, quotes and agreements', accent: '#524CE3', dark: '#96A2FC' },
  { dir: 'arctic', name: 'Arctic', what: 'A notetaker that records and writes up your meetings', accent: '#3E7A99', dark: '#7FB9D8' },
  { dir: 'corsac', name: 'Corsac', what: 'Documents sent for signature, with a sealed copy', accent: '#948C82', dark: '#A39A8F' },
  { dir: 'pampas', name: 'Pampas', what: 'Forms you share by link or put on your website', accent: '#A4604E', dark: '#DA9580' },
  { dir: 'culpeo', name: 'Culpeo', what: 'Support chat, with an agent that can answer', accent: '#8F6295', dark: '#D0ACD5' },
  { dir: 'cape', name: 'Cape', what: 'A call centre in the browser', accent: '#748D53', dark: '#A6BE8A' },
  { dir: 'library', name: 'Vulpes', what: 'Pages, documents and files, and the suite\'s file store', accent: '#2F7A6C', dark: '#7CC2B2' },
  { dir: 'swift', name: 'Swift', what: 'Marketing: emails, posts, outreach, pages and ads', accent: '#067555', dark: '#8AE4BF' },
  { dir: 'sechura', name: 'Sechura', what: 'Boards, automations, approvals and a client portal', accent: '#7839A5', dark: '#CC95FA' },
];

export const svg = (name, size = 18) =>
  `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name]}</svg>`;
