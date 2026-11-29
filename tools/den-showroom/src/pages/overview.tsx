import { useState } from 'react';
import { Page, Section } from '../kit';
import { Usage, componentHref, sectionId } from '../documentation';
import catalogue from '../generated/examples.json';
import { EXAMPLES } from '../examples';
import { PAGES } from './pages-list';
import { Icon, ICON_NAMES, type IconName } from '@brand/react/icons';
import { SectionHead } from '@brand/react/Frame';
import { ToolbarBand } from '@brand/react/ToolbarBand';
import { SearchInput } from '@brand/react/inputs';
import { FilterMenu } from '@brand/react/Filter';
import { EmptyState } from '@brand/react/feedback';
import { Link } from '@brand/react/Link';
import { Table, THead, TBody, Tr, Th, Td } from '@brand/react/Table';
import type { PageProps } from './index';

/** The import order a product's root layout uses, with the worn product's own two stylesheets. */
const adoption = (id: string, name: string) => `// Load once, in this order, from your product's root layout.
import "@brand/dist/core.css";
import "@brand/dist/product-${id}.css";
import "@brand/css/den.css";
import "@brand/css/ui.css";
import "@brand/css/shell.css";
import "@brand/dist/v9/core.css";
import "@brand/dist/v9/product-${id}.css";
import "@brand/css/den-v9.css";
import "@brand/css/kit.css"; // every family, the v9 instruments included

// Opt in on the root element. ${name} wears product-${id}.css; use your product's own id.
<html data-den="v9">
  <body>{children}</body>
</html>`;

/** Helpers with no look of their own: the catalogue shows what they are for instead of an empty box. */
const HELPERS: Record<string, { icon: IconName; label: string }> = {
  'Spinner/VisuallyHidden': { icon: 'eye-off', label: 'Words for screen readers only' },
  'icons/Icon': { icon: 'shapes', label: `${ICON_NAMES.length} interface glyphs` },
  'Notice/NavProgress': { icon: 'loader-circle', label: 'A bar at the window edge while a page loads' },
  // Mounted once per shell, or a whole page: a thumbnail of one would be a second copy.
  'Rail/Rail': { icon: 'panel-left', label: 'The rail beside this page' },
  'CommandPalette/SuiteKeys': { icon: 'search', label: 'The palette and shortcut keys, once per shell' },
  'CommandPalette/CommandPalette': { icon: 'search', label: 'The palette opened by the chord' },
  'FoxRun/FoxRun': { icon: 'sparkles', label: 'Mounted by SuiteKeys' },
  'Toaster/Toaster': { icon: 'message-square', label: 'One per app, where toasts appear' },
  'SignInScreen/SignInScreen': { icon: 'log-in', label: 'The sign-in page' },
  'PhoneSign/PhoneSign': { icon: 'smartphone', label: 'The phone leg of a signing handoff' },
  'Tabs/AnchorBehaviour': { icon: 'list', label: 'The contents links of AnchorNav' },
  // Float under the caret while text is being written: a thumbnail would draw them loose over the page.
  'Editor/EditorSuggestions': { icon: 'list', label: 'The / menu under the caret' },
  'Editor/EditorBubble': { icon: 'bold', label: 'The tools over a selection' },
};

const familyOf = (page: string) => PAGES.find(p => p.href === page)?.label ?? page;
const isReference = (page: string) => PAGES.find(p => p.href === page)?.group !== 'Library';

/** Four controls that all show a few options side by side, and the job each one does. */
const WHICH_ONE = [
  { name: 'Segmented', when: 'One value out of two to five that are all worth seeing at once, such as a status or a period. It is a radio group: pressing a segment chooses it, and it posts a value.' },
  { name: 'ToggleGroup', when: 'Settings that are on or off, one at a time or several together, such as alignment or bold and italic. Each press flips a pressed state.' },
  { name: 'ViewSwitcher', when: 'How one list is drawn: a board, a table or cards. It remembers the choice, a view in the address wins, and it drops to icons when its toolbar is narrow.' },
  { name: 'ButtonGroup', when: 'Separate actions that belong together, such as moving a deal and adding a task. Nothing is chosen; a toggle among them shows its pressed state. One main action with alternatives is a SplitButton.' },
];

export function OverviewPage({ product }: PageProps) {
  const unique = catalogue.filter((item, i, all) => all.findIndex(other => other.key === item.key) === i);
  // Library families first, in the order the catalogue was written, then the canon reference pages.
  const pages = [...new Set(unique.map(item => item.page))].sort((a, b) => Number(isReference(a)) - Number(isReference(b)));
  const [query, setQuery] = useState('');
  const [filters, setFilters] = useState<Record<string, string>>({});
  const term = query.trim().toLowerCase();
  const families = pages.filter(page => !filters.family || filters.family === page).map(page => {
    const all = unique.filter(item => item.page === page);
    return { page, label: familyOf(page), total: all.length, items: all.filter(item => !term || item.name.toLowerCase().includes(term) || familyOf(page).toLowerCase().includes(term)) };
  }).filter(family => family.items.length);
  const guideHref = (name: string) => { const item = unique.find(entry => entry.name === name)!; return componentHref(item.page, item.key); };
  return <Page title="Overview" lede="One component library, worn by every den product.">
    <Section title="Build from the library">
      <p className="sr-story">The component library every den product builds its screens from: Fennec, Corsac, Pampas, Arctic, Culpeo, Cape and Vulpes, and the Admin console. It wears the den canon and is drawn, in every state and for every product, by this showroom.</p>
      <p className="sr-story">Start with the component, then choose its state and size. Use the product picker to see how the same component wears each accent.</p>
    </Section>
    <Section title="Adopt the kit" lede="Keep the product's committed packages/brand symlink. Here @brand resolves to that package; use your product's existing alias when copying an import.">
      <Usage code={adoption(product.id, product.name)} label={`${product.name} setup`} />
      <p className="sr-story">The kit is an explicit opt-in. Keep the shared styles in their declared layers, use chassis roles for layout additions, and put a missing reusable component in the library. The product keeps its data, routing and permissions.</p>
    </Section>
    <Section title="Which one" lede="Four controls show a few options side by side. Each has one job.">
      <Table caption="Choosing between Segmented, ToggleGroup, ViewSwitcher and ButtonGroup" stack><THead><Tr><Th width={160}>Component</Th><Th>Reach for it for</Th></Tr></THead><TBody>
        {WHICH_ONE.map(row => <Tr key={row.name}><Td><Link href={guideHref(row.name)}>{row.name}</Link></Td><Td>{row.when}</Td></Tr>)}
      </TBody></Table>
    </Section>
    <Section title="Components" lede={`${unique.length} components in ${pages.length} families, each with typed usage, generated props and live specimens. Open a component for its API and complete states.`}>
      <ToolbarBand label="Find a component">
        <SearchInput aria-label="Filter components by name or family" placeholder="Filter by name or family" value={query} onValueChange={setQuery} />
        <FilterMenu value={filters} onValueChange={setFilters} facets={[{ name: 'family', label: 'Family', anyLabel: `All ${pages.length} families`, options: pages.map(page => ({ value: page, label: familyOf(page), hint: unique.filter(item => item.page === page).length })) }]} />
      </ToolbarBand>
      {families.length ? families.map(family => <section className="sr-catalogue-family" key={family.page} aria-labelledby={`family-${sectionId(family.label)}`}>
        <SectionHead as="h3" id={`family-${sectionId(family.label)}`} title={family.label} count={family.items.length} aside={family.items.length < family.total ? `of ${family.total}` : undefined} actions={<Link href={`#${family.page}`}>Open the page</Link>} />
        <ul className="sr-catalogue">{family.items.map(item => {
          const helper = HELPERS[item.key];
          const preview = EXAMPLES.find(example => example.page === item.page && example.key === ("previewKey" in item ? item.previewKey : item.key))?.preview;
          return <li className="sr-catalogue-card" key={item.key}>
            <div className="sr-thumbnail" aria-hidden="true" inert>
              {helper
                ? <div className="sr-thumbnail-helper"><Icon name={helper.icon} size={28} /><span>{helper.label}</span></div>
                : <div className="sr-thumbnail-stage">{preview}</div>}
            </div>
            <a className="sr-link" href={componentHref(item.page, item.key)}>{item.name}</a>
          </li>;
        })}</ul>
      </section>) : <EmptyState title="No components match" hint="Try another name, or clear the family filter." filtered />}
    </Section>
  </Page>;
}
