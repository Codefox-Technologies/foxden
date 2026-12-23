import { PageHeader } from "@brand/react/feedback";
import { Button } from "@brand/react/controls";
import { Figure, FiguresBand } from "@brand/react/Figures";
import { goTitle } from "@brand/react/shortcuts";
import { Force, Page, Section, Specimen } from "../kit";
import type { PageProps } from "./index";
import { PAGES } from "./pages-list";

const RailIcon = () => (
  <svg width={18} height={18} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M4 4h16v16H4z" />
    <path d="M4 10h16" />
  </svg>
);

/** A rail row drawn in place. A row with a letter is a real page with the letter the showroom's own keys
 * listen for (its `key` in pages-list.ts), so a drawn letter always does what it says. */
function RailRow({ label, href, active = false, force, letter, badge }: { label: string; href?: string; active?: boolean; force?: string; letter?: string; badge?: string }) {
  return (
    <Force state={force}>
      <a
        href={href ? `#${href}` : "#/frame"}
        className={`fx-rail-link${active ? " fx-rail-link-active" : ""}`}
        aria-current={active ? "page" : undefined}
        title={letter ? goTitle(label, letter) : undefined}
        aria-keyshortcuts={letter ? `g ${letter}` : undefined}
        onClick={href ? undefined : (e) => e.preventDefault()}
      >
        <span className="fx-rail-icon">
          <RailIcon />
        </span>
        <span className="fx-rail-label">{label}</span>
        {badge && <span className="fx-rail-badge">{badge}</span>}
        {letter && (
          <kbd className="fx-rail-key" aria-hidden="true">
            {letter.toUpperCase()}
          </kbd>
        )}
      </a>
    </Force>
  );
}

/** Pages that claim their letter, so the specimen's letters are the ones the showroom's rail has whatever its search. */
const LETTERED = ["/overview", "/forms", "/icons", "/navigation", "/table-kit"].map((href) => PAGES.find((p) => p.href === href)!);

export function FramePage({ v9 }: PageProps) {
  return (
    <Page
      title="Frame and rail"
      lede="The navigation, top bar, page heading and cards form the screen. On a phone, the navigation moves into a drawer. Use Tab to reach Skip to content before the navigation."
    >
      <Section title="The regions">
        <div className="fx-table-wrap">
          <table className="fx-table">
            <thead>
              <tr>
                <th>Region</th>
                <th>What it is</th>
              </tr>
            </thead>
            <tbody>
              <tr><td>Rail</td><td>One deep rail per species, all eight at about one depth; the active page is the fill with a 1px lift and a 3px side marker in the head's light tint.</td></tr>
              <tr><td>Top bar</td><td>Breadcrumbs left; sync state, notifications and Help right, as named buttons. White.</td></tr>
              <tr><td>Head band</td><td>The page head and, by composition, the figures or the record's key facts, on the species' palest wash over a hairline. The title in the species' deep.</td></tr>
              <tr><td>Working surface</td><td>White cards on the white page; the panel marks the product's own surfaces.</td></tr>
            </tbody>
          </table>
        </div>
      </Section>
      <Section title="A head band, by composition" lede="A collection: head, scope line and one strip of figures. The figure tiles stay white paper on the wash.">
        <div className="fx-head-band sr-bleed">
          <PageHeader
            title="Documents"
            description="6 documents: 2 out for signature, 2 completed, and 1 declined needs your reply."
            actions={<Button variant="primary">New document</Button>}
          />
          <p className="fx-hint">
            <b>All documents you can see</b>, as of 11:43. Signatures count from Monday.
          </p>
          <FiguresBand label="Documents at a glance">
            <Figure name="Out for signature" value={2} unit="documents" detail="1 of 4 signatures in" onPress={() => {}} />
            <Figure name="Completed" value={2} detail="Sealed, certificate attached" onPress={() => {}} />
            <Figure name="Signatures this week" value={5} detail="Since Monday" />
            <Figure name="Declined" value={1} detail="Reseller Addendum, by Priya" tone="urgent" onPress={() => {}} />
          </FiguresBand>
        </div>
      </Section>
      <Section title="Rail rows, every state" lede="The real rail classes, forced: rest, hover, keyboard focus (the suite ring in the head's light tint), the active page, and the active page under focus. At rest a row draws no letter.">
        <div className="sr-row" style={{ alignItems: "flex-start" }}>
          <Specimen caption="Rows">
            <div className="fx-rail sr-rail-specimen">
              <nav className="fx-rail-nav" aria-label="Rail rows, forced states">
                <RailRow label="Rest" badge="6" />
                <RailRow label="Hover" force="hover" />
                <RailRow label="Focus" force="focus" />
                <RailRow label="Active page" active badge="2" />
                <RailRow label="Active and focus" active force="focus" />
              </nav>
            </div>
          </Specimen>
        </div>
      </Section>
      <Section
        title="A rail longer than its window"
        lede="On a window too short for every row, the nav scrolls on its own and keeps the head and the account in place. With fadeEdges, its rows fade out at an edge with more past it, so the rail says it scrolls before anyone tries, and the current row arrives clear of the fade; a nav that fits fades nothing. Off by default, for a rail whose own block pins rows at its edges. Scroll the specimen: the foot's fade goes as the last row arrives, and the head's comes in."
      >
        <div className="sr-row" style={{ alignItems: "flex-start" }}>
          <Specimen caption="Twelve rows in the height of six">
            <div className="fx-rail sr-rail-specimen">
              <nav className="fx-rail-nav fx-rail-nav-fades sr-rail-short" aria-label="A rail longer than its window">
                {["Home", "Calendar", "Contacts", "Segments", "Topics", "Do not mail", "Campaigns", "Journeys", "Templates", "Results", "Posts", "Settings"].map((label, i) => (
                  <RailRow key={label} label={label} active={i === 0} />
                ))}
              </nav>
            </div>
          </Specimen>
        </div>
      </Section>
      <Section
        title="Go to"
        lede={<>Every page on the rail has a letter that reaches it after G. Hover a row and its tooltip says the whole chord, &ldquo;Overview (G then O)&rdquo;; Help lists the same. Press <kbd className="fx-kbd">G</kbd> now: the rail at the left lights its letters and &ldquo;Go to…&rdquo; appears at the foot of the screen. A letter goes there; Escape, any other key or two seconds leaves it. G never arms in a field, a menu or a dialog, and at rest the letters are not drawn.</>}
      >
        <div className="sr-row" style={{ alignItems: "flex-start" }}>
          <Specimen caption="Armed by G: the letters lit, each one going where it says">
            <div className="fx-rail sr-rail-specimen" data-fx-go="">
              <nav className="fx-rail-nav" aria-label="Rail rows while go to is armed">
                {LETTERED.map((p, i) => (
                  <RailRow key={p.href} label={p.label} href={p.href} letter={p.key} active={i === 3} />
                ))}
              </nav>
            </div>
          </Specimen>
          {v9 && (
            <Specimen caption="The hint while go to is armed (v9 only)">
              <div className="fx-go-hint sr-go-hint-specimen" aria-hidden="true">
                <kbd className="fx-kbd">G</kbd>
                <span>Go to…</span>
              </div>
            </Specimen>
          )}
        </div>
      </Section>
    </Page>
  );
}
