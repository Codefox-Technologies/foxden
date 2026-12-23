import { placeName } from "@codefox/shared/apps/places.ts";
import { CAPABILITIES, STEP_FACTS } from "@codefox/shared/contracts/config-state.ts";
import { PRODUCT_LINKS } from "@codefox/shared/env/links.ts";
import { LIBRARY_OBJECT_APPS, filesLinkPurpose } from "@codefox/shared/storage/library-apps.ts";
import type { AppId } from "@codefox/shared/contracts/events.ts";
import type { AppMirror } from "@/modules/mirror/service";

/**
 * How the installed products work together, in an operator's words.
 *
 * Each integration is a pair of products and what the pair does for a person,
 * wired by rows of `PRODUCT_LINKS` (`packages/shared/src/env/links.ts`).
 * `needs` lists what must be in place: each
 * entry is one requirement, met by any of its link ids (a box-key-file row and
 * its codefox-box-key twin read the same keys, so either one wired is enough).
 * Whether an end is in place is what each product reports in its mirror's
 * `config.links` (`linkEnds`); Admin never sees a secret.
 */
export interface Integration {
  id: string;
  /** The two products, the one that sends first. */
  apps: readonly [AppId, AppId];
  /**
   * What it does for a person, in one sentence that is true once it is working, with each app called what the menu
   * calls it. This list is the only place it is written: what a connection gives, and what an app would add.
   */
  does: string;
  /** One thing to do with it now: the page it is done on and what the button says. */
  tryNow?: { app: AppId; path: string; label: string };
  needs: readonly (readonly string[])[];
  /** A step no key can show: done in a product's own settings. Shown while the integration is otherwise in place. */
  step?: string;
  /** The page that does `step`: the product it is in, its path there and what the link says. */
  stepAt?: { app: AppId; path: string; label: string };
  /** A link that, wired at both ends, does `step` itself, so no step is left once it reports ready. */
  stepDoneBy?: string;
  /**
   * A fact one product reports as a ready link end (`STEP_FACTS`) once `step` is done in its own settings. With
   * `saidOnly`, a product from before it reported the fact is taken at its word that the link works, as it always was:
   * the step shows only where the product says it is left.
   */
  stepDoneByFact?: { app: AppId; id: string; saidOnly?: boolean };
}

const INTEGRATIONS: readonly Integration[] = [
  {
    id: "meetings-crm",
    apps: ["recall", "fennec"],
    does: "Each meeting, with its notes, lands on the contact and the deal it was about.",
    tryNow: { app: "fennec", path: "/contacts", label: "Open somebody you met" },
    needs: [["arctic->fennec", "webhook:recall-fennec"]],
  },
  {
    id: "signatures-crm",
    apps: ["fennec", "corsac"],
    does: "Quotes and contracts go out for signature from a deal, and each view and signature comes back to it.",
    tryNow: { app: "fennec", path: "/deals", label: "Open a deal, and send its agreement" },
    needs: [["fennec->corsac"], ["corsac->fennec", "events:corsac-fennec"], ["corsac-activity->fennec"]],
    step: "In Signatures, share the templates Customers may use with your company, then choose them in Customers, under Settings, Integrations.",
    stepAt: { app: "fennec", path: "/settings/integrations#paper-templates", label: "Choose the templates in Customers" },
    stepDoneByFact: { app: "fennec", id: STEP_FACTS.fennecPaperTemplates },
  },
  {
    id: "calls-crm",
    apps: ["cape", "fennec"],
    does: "Call somebody from their page in Customers, and each call, with its recording and transcript, is kept there.",
    tryNow: { app: "fennec", path: "/contacts", label: "Call somebody from their page" },
    needs: [["cape->fennec"]],
    step: "In Phone, under Settings, Recording and AI, switch on sending calls to Customers, and hand Customers the people Phone had saved if it offers them.",
    stepAt: { app: "cape", path: "/admin/recording", label: "Open that page in Phone" },
    stepDoneByFact: { app: "cape", id: STEP_FACTS.capeCallsToFennec, saidOnly: true },
  },
  {
    id: "chats-crm",
    apps: ["communications", "fennec"],
    does: "A conversation shows who the visitor is in Customers, and a new visitor becomes a lead with one press.",
    tryNow: { app: "communications", path: "/inbox", label: "Open a conversation, and its context" },
    needs: [["communications->fennec"]],
  },
  {
    id: "pages-to-support",
    apps: ["library", "communications"],
    does: "Support answers from the pages you choose in Documents and says when one changes, and an answer nothing covered can become a page.",
    tryNow: { app: "communications", path: "/knowledge?source=new", label: "Answer from a page" },
    needs: [["communications-files->library", filesLinkPurpose("communications")]],
  },
  {
    id: "marketing-crm",
    apps: ["growth", "fennec"],
    does: "Marketing mails the people in Customers, and a person who says stop is stopped in both.",
    tryNow: { app: "growth", path: "/contacts", label: "See your customers in Marketing" },
    needs: [["growth->fennec"]],
  },
  {
    id: "forms-marketing",
    apps: ["pampas", "growth"],
    does: "A form adds the people who fill it in to your lists, or answers one of your surveys.",
    tryNow: { app: "growth", path: "/forms", label: "Add a form that signs people up" },
    needs: [["pampas->growth"]],
  },
  {
    id: "releases-signatures",
    apps: ["growth", "corsac"],
    does: "A customer's permission to use their words or picture goes out for signature, on the company's own template.",
    tryNow: { app: "growth", path: "/reviews", label: "Ask for a permission" },
    needs: [["growth->corsac"]],
  },
  {
    id: "outreach-calls",
    apps: ["growth", "cape"],
    does: "An outreach sequence puts its people on your call lists, and Phone checks before each call that the person is still in it.",
    tryNow: { app: "growth", path: "/outreach", label: "Add a call to a sequence" },
    needs: [["growth->cape"]],
  },
  {
    id: "outreach-whatsapp",
    apps: ["growth", "communications"],
    does: "An outreach sequence sends approved WhatsApp messages from Support's number, and what comes back is heard in Marketing.",
    tryNow: { app: "growth", path: "/outreach", label: "Add a WhatsApp step to a sequence" },
    needs: [["growth->communications"]],
  },
  {
    id: "support-and-marketing",
    apps: ["growth", "communications"],
    does: "A mention can be handed to Support as a conversation, and outreach email waits while Support is talking to someone.",
    tryNow: { app: "growth", path: "/inbox", label: "Hand a mention to Support" },
    needs: [["growth->communications"]],
  },
  {
    id: "outreach-booking",
    apps: ["growth", "recall"],
    does: "Outreach mail carries the sender's own booking link.",
    tryNow: { app: "growth", path: "/outreach", label: "Put your booking link in a sequence" },
    needs: [["growth->arctic"]],
  },
  {
    id: "work-crm",
    apps: ["sechura", "fennec"],
    does: "A client's open work shows on their company and deals in Customers, and a won deal can make a project in Work, where a board has an automation for it.",
    tryNow: { app: "sechura", path: "/settings/clients", label: "Link a client to their company" },
    needs: [["sechura->fennec"]],
  },
  {
    id: "forms-to-boards",
    apps: ["pampas", "sechura"],
    does: "Each answer to a form becomes a record on a board, with its files, and the board shows the forms that feed it.",
    tryNow: { app: "pampas", path: "/forms", label: "Send a form to a board" },
    needs: [["pampas->sechura"]],
  },
  {
    id: "work-signatures",
    apps: ["sechura", "corsac"],
    does: "A document goes out for signature from a record, and the record shows when it is signed.",
    tryNow: { app: "sechura", path: "/", label: "Send a document from a record" },
    needs: [["sechura->corsac"]],
  },
  {
    id: "support-to-work",
    apps: ["communications", "sechura"],
    does: "A conversation can become an item on a board, shows where it stands, and Support says when it is done so the customer can be told.",
    tryNow: { app: "communications", path: "/inbox", label: "Turn a conversation into work" },
    needs: [["communications->sechura"]],
  },
  {
    id: "meetings-to-work",
    apps: ["recall", "sechura"],
    does: "What a meeting agreed goes on a board in Work, each item with its owner and its day, and is ticked off in the meeting when it is finished there.",
    tryNow: { app: "recall", path: "/", label: "Put a meeting's items on a board" },
    needs: [["arctic->sechura"]],
  },
  {
    id: "website-leads",
    apps: ["pampas", "fennec"],
    does: "Each form a visitor fills in can become a lead.",
    tryNow: { app: "pampas", path: "/forms", label: "Turn a response into a lead" },
    // `pampas->fennec` is the pair the installer writes; Fennec's secret alone (set by hand) still needs Pampas paired.
    needs: [["pampas->fennec", "website:pampas-fennec"]],
    step: "Select Connect the products and the server pairs them, or pair Customers yourself in the Settings of Forms.",
    stepDoneBy: "pampas->fennec",
  },
  {
    id: "client-spaces",
    apps: ["fennec", "library"],
    does: "Each client has a space for their documents, and a deal can have a room to share with the people buying.",
    tryNow: { app: "fennec", path: "/companies", label: "Open a client's documents" },
    needs: [["fennec->library"]],
  },
  {
    id: "call-notes-library",
    apps: ["cape", "library"],
    does: "Phone calls are filed as notes that Documents can search and answer from.",
    needs: [["library->cape"]],
  },
  {
    id: "meeting-notes-library",
    apps: ["recall", "library"],
    does: "Meetings shared with the company become call notes that Documents can search and answer from.",
    tryNow: { app: "library", path: "/search", label: "Look for something said in a meeting" },
    needs: [["arctic->library"]],
  },
  {
    id: "signed-library",
    apps: ["corsac", "library"],
    does: "Signed documents are filed in Documents, and a room can show one to the people allowed to see it.",
    tryNow: { app: "corsac", path: "/documents", label: "Open a signed document" },
    // Library's key for Corsac too: a room's signing step works as Corsac's Vulpes Library agent, so its NDA is filed.
    // And Corsac's webhook to Library, so a room opens the moment its document is signed.
    needs: [["corsac->library"], ["library->corsac"], ["corsac-webhook->library"]],
  },
  ...LIBRARY_OBJECT_APPS.map((app): Integration => ({
    id: `files-${app}`,
    apps: [app, "library"],
    does: `Files from ${placeName(app, app)} are kept in Documents, and backed up with them.`,
    needs: [[`${app}-files->library`, filesLinkPurpose(app)]],
  })),
];

export type IntegrationState =
  /** Every end reports what it needs. */
  | "working"
  /** In place, apart from a step done in a product's own settings. */
  | "step"
  /** An end reports something missing. */
  | "off"
  /** A product at either end is not answering Admin: nothing about the link can be known until it is back. */
  | "down"
  /** A product did not report (it refused Admin, or runs a build from before it could). */
  | "unknown";

export interface IntegrationView extends Integration {
  state: IntegrationState;
  /** The product that could not say, for `unknown`; the product that is not answering, for `down`. */
  silent: AppId | null;
}

/** Two apps and everything they do together: one row of the Connections page. */
export interface ConnectedPair {
  /** Stable for the pair, whichever comes first: "cape+fennec". */
  id: string;
  apps: readonly [AppId, AppId];
  items: readonly IntegrationView[];
  /** The state that most needs a person, so a pair says it works only when all of it does. */
  state: IntegrationState;
}

const WORST_FIRST: readonly IntegrationState[] = ["down", "off", "step", "unknown", "working"];

const isFiles = (item: { id: string }) => item.id.startsWith("files-");

/** The apps whose files are kept in Documents and need nothing: said once for all of them, not on a row each. */
export function filesKept(items: readonly IntegrationView[]): AppId[] {
  return items.filter((item) => isFiles(item) && item.state === "working").map((item) => item.apps[0]);
}

/** The integrations gathered by their two apps, in the order the list has them, those that need a person first. */
export function connectedPairs(all: readonly IntegrationView[]): ConnectedPair[] {
  const kept = new Set(filesKept(all));
  const items = all.filter((item) => !(isFiles(item) && kept.has(item.apps[0])));
  const pairs = new Map<string, IntegrationView[]>();
  for (const item of items) {
    const id = [...item.apps].sort().join("+");
    pairs.set(id, [...(pairs.get(id) ?? []), item]);
  }
  return [...pairs]
    .map(([id, own]) => ({ id, apps: own[0]!.apps, items: own, state: WORST_FIRST.find((state) => own.some((item) => item.state === state))! }))
    .sort((a, b) => Number(a.state === "working") - Number(b.state === "working"));
}

/** Each app that is not on this server and works with one that is, with what it would add here. */
export function whatOthersAdd(installed: readonly AppId[]): Array<{ app: AppId; adds: Array<{ id: string; with: AppId; does: string }> }> {
  const would = new Map<AppId, Array<{ id: string; with: AppId; does: string }>>();
  for (const { id, apps, does } of INTEGRATIONS) {
    const [missing, ...rest] = apps.filter((app) => !installed.includes(app));
    if (!missing || rest.length) continue;
    const other = apps.find((app) => app !== missing)!;
    // Where its files are kept is not a reason to add an app.
    if (!isFiles({ id })) would.set(missing, [...(would.get(missing) ?? []), { id, with: other, does }]);
  }
  return [...would].map(([app, adds]) => ({ app, adds }));
}

/** The products at each end of a link row, among the integration's two. */
function endsOf(linkId: string, apps: readonly AppId[]): AppId[] {
  const row = PRODUCT_LINKS.find((link) => link.id === linkId);
  if (!row) return [];
  return apps.filter((app) => row.keys[app] !== undefined);
}

/**
 * Integrations whose two products are both installed, with what each reports. `mirrors` are the installed products'
 * probes; a product with no mirror row is not installed here.
 */
export function installedIntegrations(installed: readonly AppId[], mirrors: readonly AppMirror[]): IntegrationView[] {
  const report = (app: AppId) => {
    const mirror = mirrors.find((m) => m.app === app);
    return mirror?.status === "ok" ? (mirror.config?.links ?? null) : null;
  };
  return INTEGRATIONS.filter((i) => i.apps.every((app) => installed.includes(app))).map((integration) => {
    // A product that is not answering says nothing about its ends, and a link to it cannot work whatever the other end
    // reports: the row says so, and its fix is the product, never the pairing.
    const down = integration.apps.find((app) => mirrors.find((m) => m.app === app)?.status === "unreachable");
    if (down) return { ...integration, state: "down" as const, silent: down };
    let silent: AppId | null = null;
    let off = false;
    let met = true;
    let stepDone = false;
    for (const alternatives of integration.needs) {
      // One alternative is enough; it is "silent" when an end of it could not report.
      const results = alternatives.map((id): "yes" | "no" | "silent" => {
        let result: "yes" | "no" | "silent" = "yes";
        for (const app of endsOf(id, integration.apps)) {
          const ends = report(app);
          if (ends === null) {
            silent ??= app;
            if (result === "yes") result = "silent";
          } else if (!ends.some((end) => end.id === id && end.ready)) result = "no";
        }
        if (result === "yes" && id === integration.stepDoneBy) stepDone = true;
        return result;
      });
      if (results.includes("yes")) continue;
      met = false;
      if (results.every((r) => r === "no")) off = true;
    }
    const fact = integration.stepDoneByFact;
    if (fact) {
      const said = report(fact.app)?.find((end) => end.id === fact.id);
      if (said ? said.ready : fact.saidOnly) stepDone = true;
    }
    const state: IntegrationState = met ? (integration.step && !stepDone ? "step" : "working") : off ? "off" : "unknown";
    return { ...integration, state, silent: state === "unknown" ? silent : null };
  });
}

/**
 * The one fix a row says, or "" when it needs none. A link not wired is fixed the way every product's Setup says to
 * fix its links (`CAPABILITIES.links` in `@codefox/shared/contracts/config-state.ts`), so the two never drift; a step
 * left is the integration's own; a product that did not report is asked to update. `name` says a product's name.
 */
export function integrationHint(item: IntegrationView, name: (app: AppId) => string): string {
  if (item.state === "off") return `${CAPABILITIES.links.fix}.`;
  if (item.state === "step") return item.step ?? "";
  if (item.state === "down" && item.silent) return `${name(item.silent)} is not answering, so this waits until it is back. Restarting it usually brings it back.`;
  if (item.state === "unknown" && item.silent) {
    return `${name(item.silent)} did not say: it is not reachable, or runs a build from before it could. Update it with \`foxden update\`.`;
  }
  return "";
}

/**
 * The products "Connect the products" would change, and so restart: each one that answers and reports an end of a
 * box-key link to another installed product as not in place (`foxden link set` writes only the blank ends). A product
 * that is not answering reports nothing and is left out.
 */
export function productsToWire(installed: readonly AppId[], mirrors: readonly AppMirror[]): AppId[] {
  const wired = new Set(PRODUCT_LINKS.filter((link) => link.scheme === "box-key-file").map((link) => link.id));
  return installed.filter((app) => {
    const mirror = mirrors.find((m) => m.app === app);
    if (mirror?.status !== "ok") return false;
    return (mirror.config?.links ?? []).some((end) => {
      if (end.ready || !wired.has(end.id)) return false;
      const link = PRODUCT_LINKS.find((row) => row.id === end.id)!;
      const peer = link.from === app ? link.to : link.from;
      return installed.includes(peer);
    });
  });
}

const list = new Intl.ListFormat("en-GB", { style: "long", type: "conjunction" });

/** The confirmation of "Connect the products", naming the products whose links change and so restart. */
export function connectAsk(restarting: readonly string[]): string {
  const who = restarting.length === 0 ? "The products whose links change restart"
    : restarting.length === 1 ? `${restarting[0]} restarts` : `${list.format(restarting)} restart`;
  return `Connect your products to each other?\n\n${who}, and ${restarting.length === 1 ? "is" : "are"} back in a minute or two.`;
}
