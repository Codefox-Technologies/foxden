import { useEffect, useRef, useState } from "react";
import { BoardCard } from "@brand/react/Board";
import { Button } from "@brand/react/controls";
import { Figure, Tiles } from "@brand/react/Figures";
import { Fox, FOX_MOMENTS, type FoxMoment } from "@brand/react/Fox";
import { Icon } from "@brand/react/icons";
import { Link } from "@brand/react/Link";
import { NotificationPanel, type NotificationItem } from "@brand/react/Notifications";
import { Loading, SkeletonText } from "@brand/react/Skeleton";
import { Table, THead, TBody, Tr, Th, Td } from "@brand/react/Table";
import { toast } from "@brand/react/Toaster";
import { InUse, Page, Section, Specimen } from "../kit";
import { ACCEPTANCE_SCREENS } from "../acceptance/screens";
import { useVars } from "../vars";
import type { PageProps } from "./index";

/** The width a screen is drawn at in the In use frame, then scaled to fit. */
const DRAWN = 1440;
const TALL = 900;

/** The worn product's first acceptance screen, live, with a button that opens it again. */
function Arriving({ product }: { product: string }) {
  const screen = ACCEPTANCE_SCREENS.find((s) => s.product === product) ?? ACCEPTANCE_SCREENS[0]!;
  const box = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(0.5);
  const [run, setRun] = useState(0);
  useEffect(() => {
    const node = box.current;
    if (!node) return;
    const observer = new ResizeObserver(([entry]) => setScale(entry!.contentRect.width / DRAWN));
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  const href = `#/acceptance/${screen.slug}`;
  return (
    <div className="sr-motion-arrive">
      <div className="sr-motion-arrive-bar">
        <Button size="sm" onClick={() => setRun((n) => n + 1)}><Icon name="rotate-ccw" />Play again</Button>
        <Link href={href} standalone>Open {screen.title}</Link>
      </div>
      <div ref={box} className="sr-motion-frame" style={{ height: TALL * scale }}>
        <iframe key={run} title={`${screen.title}, arriving`} src={href} width={DRAWN} height={TALL} style={{ scale: String(scale) }} tabIndex={-1} />
      </div>
    </div>
  );
}

type Timing = { token: string; job: string; ease?: string; press?: boolean };

const TIMINGS: Timing[] = [
  { token: "--fx-motion", job: "Hover, a state change, a menu or dialog opening: the interface noticing." },
  { token: "--fx-motion-press", job: "Feedback on the press itself. Shorter than a hover, so the acknowledgement never outlives the press.", press: true },
  { token: "--fx-motion-slow", job: "A drawer, a sheet, a larger surface; and the unit the page's arrival is counted in (two of these long, a quarter apart)." },
  { token: "--fx-ease", job: "The settling curve. It never overshoots, so it is right for anything that simply appears." },
  { token: "--fx-ease-spring", job: "Overshoots about 6%. Only for motion that continues a gesture the user started, such as a drawer thrown home.", ease: "--fx-ease-spring" },
];

/** A dot that crosses its track at one token's speed and curve each time you press Play. */
function Run({ timing }: { timing: Timing }) {
  const [across, setAcross] = useState(false);
  const duration = timing.token.startsWith("--fx-ease") ? "var(--fx-motion-slow)" : `var(${timing.token})`;
  const ease = timing.token.startsWith("--fx-ease") ? `var(${timing.token})` : "var(--fx-ease)";
  if (timing.press) return <Button size="sm">Press and hold</Button>;
  return (
    <span className="sr-motion-run">
      <span className="sr-motion-track"><span className="sr-motion-dot" style={{ transition: `translate ${duration} ${ease}`, translate: across ? "88px 0" : "0 0" }} /></span>
      <Button size="sm" variant="ghost" onClick={() => setAcross((a) => !a)}>Play</Button>
    </span>
  );
}

function TimingRows() {
  const [ref, values] = useVars<HTMLDivElement>(TIMINGS.map((t) => t.token), "timings");
  return (
    <div ref={ref}><Table caption="Motion tokens in css/den.css">
      <THead><Tr><Th>Token</Th><Th>Value here</Th><Th>Its job</Th><Th>Try it</Th></Tr></THead>
      <TBody>
        {TIMINGS.map((t) => (
          <Tr key={t.token}>
            <Td><code className="sr-mono sr-motion-token">{t.token}</code></Td>
            <Td><code className="sr-mono">{values[t.token] || "…"}</code></Td>
            <Td>{t.job}</Td>
            <Td><Run timing={t} /></Td>
          </Tr>
        ))}
      </TBody>
    </Table></div>
  );
}

const MOMENT_WORDS: Record<FoxMoment, string> = {
  empty: "Nothing here yet",
  noMatches: "Nothing matches",
  waiting: "Waiting on someone",
  success: "It worked",
  error: "Something failed",
  notFound: "No such page",
  welcome: "First visit",
  perched: "Keeping you company",
};

/** Every easter egg, for the team: what it is, where it lives, how to find it and how often it can happen. */
const EGGS: { name: string; where: string; how: string; often: string }[] = [
  { name: "Suite says hello", where: "The rail's Suite row (v9)", how: "Hover the row with a mouse: the six heads lift 2px, one after another from the left, and settle when you leave.", often: "Every hover; never on touch" },
  { name: "The fox watches your file", where: "Any page with a fox", how: "Drag a file over the page: an awake fox turns its head to follow it; a sleeping one flicks an ear and stays asleep.", often: "Each drag" },
  { name: "The fox reads your file", where: "Corsac's Upload document", how: "Give the drop zone a file: the fox standing on its card hops for a PDF it takes, and tilts its head twice, puzzled, at one it refuses (not a PDF, too large, or one Corsac could not open).", often: "Each file you give it" },
  { name: "Queue cleared", where: "The notification panel", how: "Read or clear the last notification on All or Unread: the caught-up fox hops once and curls back up.", often: "Only after your own read or clear" },
  { name: "A home for the flip", where: "Behind the rail's account block", how: "The first success toast of a session: a small fox rises from behind the account block, backflips and ducks back.", often: "Once a session" },
  { name: "Is it safe yet?", where: "A not-found screen", how: "Keep the pointer still for 8 seconds: the hiding fox's eyes come up over the edge for a look round, and it ducks when you move.", often: "Once a page view" },
  { name: "Night run", where: "The hidden run", how: "Open the run (type “fox” outside a field) between 19:00 and 06:00: the code behind it is a night sky with Vulpecula, the little fox, drifting across.", often: "Every run at night; a still sky under reduced motion" },
  { name: "A fox for the long wait", where: "Loading", how: "A page still loading after 6 seconds: a small listening fox appears in the skeleton's corner, moving nothing, and leaves with it.", often: "Once per Loading" },
  { name: "The palette knows the word", where: "The command palette", how: "Search for “fox”: the empty line suggests typing it outside a box.", often: "Once ever, per browser" },
  { name: "Help keeps score", where: "The Help popover", how: "Once you have found one of the fox's tricks: eight paw marks in the footer, the found ones filled, and the count on hover.", often: "Only after a trick is found" },
  { name: "It remembers you", where: "The sign-in screen", how: "On a browser where somebody has found a trick, the sign-in fox stands on the card and waves instead of peeking.", often: "Once a session, like every fox entrance" },
  { name: "Console fox", where: "The browser console", how: "Open the developer console: the fox, “Built by Codefox” and where this product's MCP server answers.", often: "Once per page load" },
];

const RECIPE = [
  "The fox's own drawing and gestures, and a moment never gets a new meaning: a sleeping fox still means nothing here, a flip still means it worked.",
  "One gesture, about a second at most, on the settling curve. Nothing loops and there is no sound.",
  "What you did not start happens at most once a session; words from the fox come once ever.",
  "Never on a primary action, a figure or the “now” marker; never in a field or under a modal; it never takes a key press or focus.",
  "Decoration only (aria-hidden), and silent and still under reduced motion.",
];

const NOW = Date.now();
const QUEUE: NotificationItem[] = [
  { id: "n1", title: <><strong>Priya Raman</strong> signed the Lumenworks order form</>, label: "Priya Raman signed the Lumenworks order form", actor: { name: "Priya Raman" }, tone: "success", createdAt: new Date(NOW - 12 * 60_000).toISOString(), readAt: null },
  { id: "n2", title: <><strong>Tobias Kerr</strong> asked you to review the renewal</>, label: "Tobias Kerr asked you to review the renewal", actor: { name: "Tobias Kerr" }, createdAt: new Date(NOW - 50 * 60_000).toISOString(), readAt: null },
];

/** A two-row feed whose read and clear really empty it, so the caught-up fox can be seen hopping. */
function QueueSpecimen() {
  const [items, setItems] = useState(QUEUE);
  const read = (ids: string[]) => setItems((all) => all.map((n) => (ids.includes(n.id) ? { ...n, readAt: new Date().toISOString() } : n)));
  return (
    <div style={{ width: "fit-content", maxWidth: "100%", overflowX: "auto", border: "1px solid var(--fx-line)", borderRadius: "var(--fx-radius-lg, 12px)" }}>
      <NotificationPanel
        items={items}
        onOpen={(n) => read([n.id])}
        onMarkRead={read}
        onMarkAllRead={() => read(items.map((n) => n.id))}
        onDismiss={(ids) => setItems((all) => all.filter((n) => !ids.includes(n.id)))}
        onClearAll={() => setItems([])}
        footer={<Button size="sm" variant="ghost" onClick={() => setItems(QUEUE)}>Fill it again</Button>}
      />
    </div>
  );
}

/** A Loading that never finishes, so the long-wait fox arrives after its six seconds. */
function WaitSpecimen() {
  const [run, setRun] = useState(0);
  return (
    <div style={{ display: "grid", gap: 12 }}>
      <Loading key={run} label="Loading a slow page"><SkeletonText lines={3} /></Loading>
      <div><Button size="sm" onClick={() => setRun((n) => n + 1)}><Icon name="rotate-ccw" />Wait again</Button></div>
    </div>
  );
}

function HiddenThings() {
  return (
    <Section title="Hidden things" lede="Small easter eggs, for whoever goes looking, and never in the way of work. Each one is a gesture the fox already has, at a moment nobody asked for it. Beyond these there are eight tricks to find by playing with any fox, and the hidden run.">
      <ol className="sr-motion-rules">
        {RECIPE.map((rule) => <li key={rule}>{rule}</li>)}
      </ol>
      <Table caption="Every easter egg in the suite">
        <THead><Tr><Th>Egg</Th><Th>Where</Th><Th>How to find it</Th><Th>How often</Th></Tr></THead>
        <TBody>
          {EGGS.map((egg) => (
            <Tr key={egg.name}>
              <Td><strong>{egg.name}</strong></Td>
              <Td>{egg.where}</Td>
              <Td>{egg.how}</Td>
              <Td>{egg.often}</Td>
            </Tr>
          ))}
        </TBody>
      </Table>
      <div className="sr-motion-specimens">
        <Specimen wide caption="Read or clear both: the caught-up fox hops and curls back up">
          <QueueSpecimen />
        </Specimen>
        <Specimen caption="Keep the pointer still for 8 seconds, then move it">
          <div style={{ display: "grid", justifyItems: "center", paddingTop: 24, borderBottom: "1px solid var(--fx-line)" }}><Fox moment="notFound" /></div>
        </Specimen>
        <Specimen caption="Wait six seconds">
          <WaitSpecimen />
        </Specimen>
        <Specimen caption="The sign-in fox peeks over its card for a stranger, and waves to a browser that has found a trick">
          <div className="fx-card" style={{ position: "relative", marginTop: 40, padding: "20px 24px", textAlign: "center" }}>
            <Fox moment="perched" welcomeBack className="fx-screen-fox" />
            <strong>Sign in</strong>
          </div>
        </Specimen>
        <Specimen caption="The first success of a session brings the rail's fox up from behind the account block">
          <div><Button onClick={() => toast("Saved", { tone: "success" })}>Post a success toast</Button></div>
        </Specimen>
      </div>
    </Section>
  );
}

export function MotionPage({ product }: PageProps) {
  return (
    <Page title="Motion" lede="How the suite moves: two curves, three durations, and a short list of what moves and what never does. Everything here is drawn by the real stylesheets and timed from css/den.css (brand.md section 6).">
      <InUse>
        <Arriving product={product.id} />
      </InUse>

      <Section title="Timing" lede="One place sets every speed, so a drawer, a rail and a dialog in two products open at the same pace. Under reduced motion each duration falls to almost nothing.">
        <TimingRows />
      </Section>

      <Section title="A page arriving" lede="Once per page, when a surface first appears; never when its content changes.">
        <ol className="sr-motion-rules">
          <li>The head comes first, then each section of the page, in reading order. Each rises ten pixels into place, two slow steps long, a quarter step after the one before.</li>
          <li>Figures, tiles and a board's columns follow a step behind the head. A card that moves to another column does not arrive again.</li>
          <li>A chart's marks come last, growing from their centre onto the axis. They do not bounce: nobody pushed them.</li>
          <li>Movement only. Nothing changes colour, ground or edge, so a page that has arrived looks exactly as it would with no motion at all.</li>
        </ol>
      </Section>

      <Section title="Hover and press" lede="A hover is the interface noticing; a press is the interface obeying, so it lands on the press and is quicker.">
        <div className="sr-motion-specimens">
          <Specimen caption="Press a button: it gives a little under your finger">
            <div className="sr-motion-row"><Button variant="primary">Send for signature</Button><Button>Preview PDF</Button></div>
          </Specimen>
          <Specimen caption="Hover a link tile: it lifts">
            <Tiles label="Pipeline"><Figure name="Open pipeline" value="900 500" unit="USD" detail="22 open opportunities" href="#/motion" /></Tiles>
          </Specimen>
          <Specimen caption="Hover a board card: it lifts">
            <BoardCard title="Tidewater Agritech" meta="Production sprint" value="54 000 USD" href="#/motion" />
          </Specimen>
        </div>
      </Section>

      <Section title="A change landing" lede="When someone changes something, the change moves into place once, on the settling curve, and nothing around it stirs. None of it plays when a page loads.">
        <ul className="sr-motion-rules">
          <li>A line tab's bar travels to the tab you chose, and the hover is a rounded ground that never touches the rule (Navigation).</li>
          <li>An accordion section glides open and shut where the browser can size to its content; elsewhere it opens at once. A step that completes fills its line towards the next.</li>
          <li>A board card moved to another column settles the last few pixels into its slot; a reordered row and the row it passed glide to their new places (Views, Lists).</li>
          <li>The bulk bar rises in with the first selection, then its count changes at once (Tables). A tag you add grows in from its start (Choosing).</li>
          <li>A saved edit draws a tick where its pencil was, holds it, then fades it; a page's saving mark draws its check when the save lands, never when the page opens (More controls, Page frame).</li>
        </ul>
      </Section>

      <Section title="Rail icons" lede="With a mouse, hover any page in the rail on the left: each icon has its own small gesture, from one shared set of eighteen (css/icon-motion.css). It plays once on hover and never loops; a touch screen never sees it.">
        <p className="sr-motion-note">The set is shared with every den product and Pulse, and a test fails any product that redefines one of its gestures.</p>
      </Section>

      <Section title="The fox" lede="One short gesture per moment, played the first time the fox is seen in a session, then it rests. It follows a nearby pointer, and you can poke it, pick it up and carry it a little way.">
        <div className="sr-motion-foxes">
          {(Object.keys(FOX_MOMENTS) as FoxMoment[]).map((moment) => (
            <figure key={moment} className="sr-motion-fox">
              <Fox moment={moment} size={56} />
              <figcaption><strong>{MOMENT_WORDS[moment]}</strong><code className="sr-mono">moment="{moment}"</code></figcaption>
            </figure>
          ))}
        </div>
      </Section>

      <HiddenThings />

      <Section title="What never moves">
        <ul className="sr-motion-rules">
          <li>The &ldquo;now&rdquo; marker. It is the present, and the present does not drift.</li>
          <li>Anything nobody pushed never bounces. The spring curve belongs only to a gesture the user started.</li>
        </ul>
      </Section>

      <Section title="Reduced motion" lede="When someone asks their device for less motion, the suite stops moving rather than moving less.">
        <ul className="sr-motion-rules">
          <li>Every duration token falls to 0.01ms, so a hover, a menu or a drawer changes state at once.</li>
          <li>The page does not arrive: every surface is simply there.</li>
          <li>A change lands at once: a tab's bar, a moved card and a reordered row are simply in their new places, and a saved edit shows its tick without drawing it.</li>
          <li>The fox is drawn at rest and never moves; rail icons hold still.</li>
          <li>To check it, turn on Reduce motion in the operating system's accessibility settings and reload this page.</li>
        </ul>
      </Section>
    </Page>
  );
}
