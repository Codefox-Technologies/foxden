import Link from "next/link";
import {
  BookOpen,
  Hash,
  Inbox,
  MessageCircle,
  PenLine,
  ShieldCheck,
  Smartphone,
  type LucideIcon,
} from "lucide-react";
import "../about.css";
import "./landing.css";
import { CodefoxByline, ProductMark } from "@/packages/brand/react/Lockup";

/**
 * The public face of the product, at /about.
 *
 * This page used to be three short paragraphs behind `WorkspaceGate`, so the
 * one screen that explains Culpeo to somebody who has not signed in was the
 * one screen they could not reach. It renders for anyone now, and it does it
 * inside the shell: `AboutShell` draws the rail with an account block or with
 * a way in, and this is only what goes in the page — on the shared frame
 * (`page-scroll` + `page`, app/globals.css), at the width, gutters and rhythm
 * every other screen gets. It took its own header bar, its own 1000px and its
 * own padding out of the way to get there.
 *
 * It is written as product marketing, for somebody deciding whether to install
 * this. Nothing here describes work that is not built: inbound
 * email, confirmed system actions and agent tool use are all deliberately
 * absent. Internal stage, canon gates and dogfood evidence are not on the page
 * either: a prospective
 * operator is not the reader of a status report.
 */

type Capability = { icon: LucideIcon; title: string; body: string };

const CAPABILITIES: Capability[] = [
  {
    // One script tag, the launcher, the panel is the same chat
    // the hosted page serves, per-inbox words/accent/mark, follows the visitor
    // across the site's pages.
    icon: MessageCircle,
    title: "A chat on your own site",
    body:
      "One script tag draws a launcher in the corner of your page. The panel is the same chat the hosted page serves, wearing that inbox’s own words, accent and mark, and a visitor’s conversation follows them from page to page.",
  },
  {
    // Assignment, public replies, private notes,
    // search and filters, explicit status; an admin reads every operational
    // inbox, a member only the ones granted.
    icon: Inbox,
    title: "One shared inbox",
    body:
      "Assign a conversation, reply publicly, add private notes the visitor never sees, search, filter, and resolve it or leave it waiting. Managers read every operational inbox; members read the ones you grant them.",
  },
  {
    // Draft mode proposes from currently effective,
    // published external knowledge with citations, plus internal summaries,
    // and every reply stays a draft until a person sends it.
    icon: PenLine,
    title: "The reply, already written",
    body:
      "Set an inbox to draft and the agent writes the answer for you from the knowledge you published for customers, with citations, and a staff-only summary beside it. Nothing reaches the visitor until someone reads it and presses send.",
  },
  {
    // Auto is per
    // inbox behind a recorded passing live evaluation and an administrator's
    // acknowledgement, with handoff, a daily limit and a per-conversation
    // guard; any staff action takes over; reply only, no actions, no tools.
    icon: ShieldCheck,
    title: "Or let it answer by itself",
    body:
      "Switch an inbox to auto and the agent answers web chat on its own, inside the evidence policy you set. It turns on once a live evaluation passes and a manager signs off, and it ships with a handoff message, a daily reply limit and a per-conversation guard. Any staff action takes the conversation back. It replies: no tools, no actions.",
  },
  {
    // Slices 1 to 7 ship. Either one thread per conversation in
    // a named channel with a live card, the conversation mirrored in, thread
    // replies reaching the visitor and the card's buttons taking over, handing
    // back or resolving; or one flat notice through an incoming webhook. Each
    // company connects its own Slack; nothing is configured by default.
    icon: Hash,
    title: "Answer from Slack",
    body:
      "An inbox opens one thread per conversation in a channel you name: a live card, the conversation mirrored into it, and a reply typed in the thread reaching the visitor. The card’s buttons take the conversation over, hand it back to the agent, or resolve it. Prefer something quieter? Point the inbox at an incoming webhook for one flat notice instead.",
  },
  {
    // The company's own number over Meta's Cloud API, one
    // number per instance routed to one inbox; the wa_id is the identity, so
    // the same person continues the same conversation. The connector is
    // finished, integrated and gated on `main` (CUL-43): what a given install still needs is its own Meta Business
    // number, which is that deployment's paperwork rather than a feature gap.
    icon: Smartphone,
    title: "WhatsApp",
    body:
      "Customers write to your own WhatsApp business number and land in the same inbox, with the same history and the same agent as the website chat. Replies go back over Meta’s Cloud API. One number per instance, routed to the inbox you choose, on a Meta app that stays yours.",
  },
];

// Install (foxden init, Compose, one image, migrations on boot), embed
// (allowed origins, then the one tag), return (the visitor returns in the same
// browser; on WhatsApp the number is the identity, so writing again continues
// it), Slack.
const steps = (whatsapp: boolean): string[] => [
  "Install it on a box you own. `foxden init` on a server, or Compose straight from the repository: the application and its assistance worker out of one image, PostgreSQL beside them, every committed migration run before boot.",
  "Put the chat where your customers are. List the origins the widget may appear on, copy the one script tag from that inbox’s card, and paste it into your site.",
  whatsapp
    ? "A customer writes from your page, or to your WhatsApp number. The conversation opens in its inbox under their name, and they can pick it up again later: in the same browser, or just by writing again."
    : "A customer writes from your page. The conversation opens in its inbox under their name, and they can pick it up again later in the same browser.",
  "Your team answers and resolves, from the inbox or from that conversation’s Slack thread. With AI connected and the inbox on draft, the reply is already written and waiting.",
];

/** A step's copy, with `code spans` marked by backticks rather than nested markup. */
function Step({ n, text }: { n: number; text: string }) {
  return (
    <div className="culpeo-landing-step">
      <span className="culpeo-landing-step-n" aria-hidden>
        {n}
      </span>
      <p>
        {text.split("`").map((part, i) =>
          i % 2 === 1 ? <code key={i}>{part}</code> : <span key={i}>{part}</span>,
        )}
      </p>
    </div>
  );
}

/**
 * The hero's picture: the culpeo the product is named for (art made for this
 * page, public/brand/about-culpeo.webp), and around it the four moments the
 * page goes on to describe, arriving one after another: a question from the
 * website, one from WhatsApp, a teammate taking a thread in Slack, and the
 * agent's draft waiting for a person to send it. The cards are HTML rather
 * than part of the image so their words stay sharp, searchable and true to
 * the screens. Decorative as a whole: the figcaption says what it shows, and
 * the cards repeat what the sections below say properly.
 */
function HeroStage({ whatsapp }: { whatsapp: boolean }) {
  return (
    <figure className="about-stage">
      <img
        className="about-stage-art"
        src="/brand/about-culpeo.webp"
        alt=""
        width={1200}
        height={933}
        fetchPriority="high"
      />
      <div className="about-stage-cards" aria-hidden>
        <div className="about-card about-card-web">
          <span className="about-card-from">
            <MessageCircle size={13} /> Website chat
          </span>
          <p>Do you open on Saturdays?</p>
        </div>
        {whatsapp && (
          <div className="about-card about-card-whatsapp">
            <span className="about-card-from">
              <Smartphone size={13} /> WhatsApp
            </span>
            <p>Can I move my booking to Friday?</p>
          </div>
        )}
        <div className="about-card about-card-slack">
          <span className="about-card-from">
            <Hash size={13} /> support · thread
          </span>
          <p>I’ll take this one.</p>
        </div>
        <div className="about-card about-card-draft">
          <span className="about-card-from">
            <ProductMark app="communications" size={14} /> Draft reply
          </span>
          <p>Yes, Saturdays from 10:00 to 14:00.</p>
          <span className="about-card-cite">
            <BookOpen size={12} /> Opening hours
          </span>
        </div>
      </div>
      <figcaption className="fx-sr-only">
        {`The culpeo, with questions arriving from a website${whatsapp ? " and from WhatsApp" : ""}, a teammate taking one in Slack, and the agent’s drafted reply waiting to be sent.`}
      </figcaption>
    </figure>
  );
}

/** `whatsapp`: COMMUNICATIONS_CONNECTORS lists it. Off by default, and then the page does not offer it. */
export function AboutLanding({ orgName, connectionsUrl = null, whatsapp = false }: { orgName: string; connectionsUrl?: string | null; whatsapp?: boolean }) {
  return (
    /* A `div`, not a `main`: the shell already renders `.fx-shell-main`, and
       the lockup and "Open the inbox" that used to head this page are the
       rail's job now. */
    <div className="page-scroll">
      <div className="page culpeo-landing">
        {/* `.about-hero` is about.css's: two columns, the stage beside the
            copy, one column on a narrow page. The copy comes first so the
            headline starts at the page's own left edge. */}
        <section className="about-hero">
          <div className="culpeo-landing-copy">
            <p className="fx-eyebrow">Self-hosted customer communications</p>
            {/* The one-line definition. LICENSE: Apache-2.0. */}
            <h1>Customer chat you run yourself.</h1>
            <p className="culpeo-landing-lede">
              {whatsapp
                ? "Culpeo Agent puts a chat on your website and your WhatsApp number into one shared inbox."
                : "Culpeo Agent puts a chat on your website into one shared inbox."} Your team answers there or from Slack, and
              the agent drafts the reply from knowledge you approved. It runs on
              your server, against your database, under Apache-2.0.
            </p>
            <div className="culpeo-landing-cta">
              <Link className="fx-btn fx-btn-primary fx-btn-touch" href="/inbox">
                Open the inbox
              </Link>
              <a className="fx-btn fx-btn-touch" href="#how">
                How it works
              </a>
            </div>
          </div>
          <HeroStage whatsapp={whatsapp} />
        </section>

        <section className="culpeo-landing-section">
          <h2>What it does</h2>
          <div className="culpeo-landing-grid">
            {CAPABILITIES.filter((item) => whatsapp || item.title !== "WhatsApp").map(({ icon: Glyph, title, body }) => (
              <article className="fx-card culpeo-landing-card" key={title}>
                <span className="culpeo-landing-glyph">
                  <Glyph size={18} aria-hidden />
                </span>
                <h3>{title}</h3>
                <p>{body}</p>
              </article>
            ))}
          </div>
        </section>

        <section className="culpeo-landing-section" id="how">
          <h2>How it works</h2>
          <div className="culpeo-landing-steps">
            {steps(whatsapp).map((text, i) => (
              <Step key={i} n={i + 1} text={text} />
            ))}
          </div>
          {/* Assistance is unavailable on a clean install and
              manual visitor, operator and MCP exchange keeps working with no AI
              configured: AI-off manual operation is the baseline. */}
          <p className="culpeo-landing-sub">
            Every step above works with no AI at all. The inbox is a whole product
            on its own. The agent is what you switch on when you want it.
          </p>
        </section>

        <section className="culpeo-landing-section">
          <h2>Self-hosted, and open</h2>
          <dl className="fx-card culpeo-landing-list">
            {/* LICENSE is Apache-2.0 with NOTICE beside it, and package.json
                declares Apache-2.0. */}
            <div>
              <dt>Apache-2.0</dt>
              <dd>
                The licence and its <code>NOTICE</code> ship in the repository.
              </dd>
            </div>
            {/* The default app address is loopback, PostgreSQL is exposed
                only on loopback, and the checked-in default does not create a
                public deployment. */}
            <div>
              <dt>Your box, your database</dt>
              <dd>
                Compose binds the application to loopback and keeps PostgreSQL
                there too, so a fresh install is private until you decide to put
                it on the internet.
              </dd>
            </div>
            {/* No public signup, no default password,
                first administrator from a CLI in the image, staff and inbox
                access managed in Settings afterwards. */}
            <div>
              <dt>No public signup, no default password</dt>
              <dd>
                The first manager is created by a command inside the image.
                From there, managers add staff and grant inbox access in
                Settings.
              </dd>
            </div>
            {/* AI runs through Codefox Admin's gateway;
                without Admin connected, AI is off. */}
            <div>
              <dt>You choose whether the AI runs</dt>
              <dd>
                Through Foxden Admin, which picks the models and owns the limits.
                Connecting it is a setting you make, not a default you inherit.
              </dd>
            </div>
            {/* GET /api/export, active admin, one JSON document
                of contacts, conversations, messages, knowledge and enough of each
                attachment to fetch its bytes. */}
            <div>
              <dt>Your data leaves whenever you want</dt>
              <dd>
                <code>GET /api/export</code> hands a manager every contact,
                conversation and message, and the knowledge base, as one JSON
                document, so you can move to another system without asking
                anyone.
              </dd>
            </div>
            {/* GET /api/openapi.json is an OpenAPI 3.1 document
                generated from the zod validators the handlers parse with.
                /api/mcp, reached through the codefox gateway. */}
            <div>
              <dt>Seams you can build on</dt>
              <dd>
                The HTTP API describes itself at <code>GET /api/openapi.json</code>{" "}
                as OpenAPI 3.1, generated from the validators the handlers
                actually parse with, and every tool on <code>/api/mcp</code> is reached
                through the Codefox suite's one MCP connection
                {connectionsUrl ? (
                  <>
                    {" "}
                    (<a href={connectionsUrl}>Connect your assistant</a>)
                  </>
                ) : (
                  " in Foxden Admin"
                )}
                .
              </dd>
            </div>
          </dl>
        </section>

        {/* Signing in is the rail's, like the lockup: a second door in the
            footer would read as the page's own, and say the wrong thing to
            whoever is already signed in. */}
        <footer className="culpeo-landing-foot">
          <p>This instance is running for {orgName.replace(/\.+$/, "")}.</p>
          <CodefoxByline ground="light" className="byline" />
        </footer>
      </div>
    </div>
  );
}
