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
  title: string;
  /** What it does for a person, one sentence. */
  does: string;
  needs: readonly (readonly string[])[];
  /** A step no key can show: done in a product's own settings. Shown while the integration is otherwise in place. */
  step?: string;
  /** A link that, wired at both ends, does `step` itself, so no step is left once it reports ready. */
  stepDoneBy?: string;
  /** A fact one product reports as a ready link end (`STEP_FACTS`) once `step` is done in its own settings. */
  stepDoneByFact?: { app: AppId; id: string };
}

export const INTEGRATIONS: readonly Integration[] = [
  {
    id: "meetings-crm",
    apps: ["recall", "fennec"],
    title: "Meetings in the CRM",
    does: "Each meeting, with its notes, lands on the contact and the deal it was about.",
    needs: [["arctic->fennec", "webhook:recall-fennec"]],
  },
  {
    id: "signatures-crm",
    apps: ["fennec", "corsac"],
    title: "Signatures from a deal",
    does: "Quotes and contracts go out for signature from a deal, and each view and signature comes back to it.",
    needs: [["fennec->corsac"], ["corsac->fennec", "events:corsac-fennec"], ["corsac-activity->fennec"]],
    step: "In Corsac Sign, share the templates Fennec may use with your company, then choose them in Fennec's Settings, Options.",
    stepDoneByFact: { app: "fennec", id: STEP_FACTS.fennecPaperTemplates },
  },
  {
    id: "calls-crm",
    apps: ["cape", "fennec"],
    title: "Calls in the CRM",
    does: "Call from a contact in Fennec, and each call, recording and transcript is logged on that contact.",
    needs: [["cape->fennec"]],
  },
  {
    id: "chats-crm",
    apps: ["communications", "fennec"],
    title: "Chats and the CRM",
    does: "A conversation shows who the visitor is in Fennec, and a new visitor becomes a lead with one click.",
    needs: [["communications->fennec"]],
  },
  {
    id: "website-leads",
    apps: ["pampas", "fennec"],
    title: "Website leads",
    does: "Each form a visitor fills in becomes a lead in Fennec.",
    // `pampas->fennec` is the pair the installer writes; Fennec's secret alone (set by hand) still needs Pampas paired.
    needs: [["pampas->fennec", "website:pampas-fennec"]],
    step: "Select Connect the products and the server pairs them, or pair Fennec yourself in Pampas Forms' Settings.",
    stepDoneBy: "pampas->fennec",
  },
  {
    id: "meeting-notes-library",
    apps: ["recall", "library"],
    title: "Meeting notes in the Library",
    does: "Meetings shared with the company become call notes the Library can search and answer from.",
    needs: [["arctic->library"]],
  },
  {
    id: "signed-library",
    apps: ["corsac", "library"],
    title: "Signed documents in the Library",
    does: "Corsac Sign files signed documents in Vulpes Library, as chosen in its Settings, and a room can show one to the people Corsac Sign allows.",
    // Library's key for Corsac too: a room's signing step works as Corsac's Vulpes Library agent, so its NDA is filed.
    // And Corsac's webhook to Library, so a room opens the moment its document is signed.
    needs: [["corsac->library"], ["library->corsac"], ["corsac-webhook->library"]],
  },
  ...LIBRARY_OBJECT_APPS.map((app): Integration => ({
    id: `files-${app}`,
    apps: [app, "library"],
    title: "Files kept in the Library",
    does: "Uploads and generated documents are stored in Vulpes Library and backed up with it.",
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
    if (fact && report(fact.app)?.some((end) => end.id === fact.id && end.ready)) stepDone = true;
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

/** One product a box could add, and what it would complete with the products installed. */
export interface Suggestion {
  missing: AppId;
  integrations: Array<{ title: string; partners: AppId[] }>;
}

/**
 * What adding one more product would give the ones installed: per missing product, the integrations it would complete,
 * one row per title with every installed partner (four products' files in the Library are one hint). `installable` is
 * every product a box can install.
 */
export function suggestedIntegrations(installed: readonly AppId[], installable: readonly AppId[]): Suggestion[] {
  const byMissing = new Map<AppId, Suggestion["integrations"]>();
  for (const integration of INTEGRATIONS) {
    const missing = integration.apps.filter((app) => !installed.includes(app));
    if (missing.length !== 1 || !installable.includes(missing[0]!)) continue;
    const partner = integration.apps.find((app) => app !== missing[0])!;
    const list = byMissing.get(missing[0]!) ?? [];
    const row = list.find((i) => i.title === integration.title);
    if (row) row.partners.push(partner);
    else list.push({ title: integration.title, partners: [partner] });
    byMissing.set(missing[0]!, list);
  }
  return [...byMissing].map(([missing, integrations]) => ({ missing, integrations }));
}
