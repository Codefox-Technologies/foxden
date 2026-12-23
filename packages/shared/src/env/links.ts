/**
 * The one table of product links, read by the installer (`tools/foxden/src/links.ts`) and by the products
 * (`./suite.ts`).
 * A derived secret that changes breaks a link on a live box, so the two schemes must stay byte for byte:
 * - `box-key-file`: the installer derives with HKDF (salt `foxden/links/v1`, info = the row's `id`) and writes
 * both `.env`s.
 * - `codefox-box-key`: each product computes `deriveSubkey(CODEFOX_BOX_KEY, purpose)` itself, and a hand-wired key
 * wins.
 * Dependency-free, so `tools/foxden` can read it without zod.
 */

import type { AppId } from "../contracts/events.ts";
import { LIBRARY_FILES_SECRET_KEY, LIBRARY_OBJECT_APPS, filesLinkPurpose, libraryFilesSecretKey } from "../storage/library-apps.ts";

export type LinkScheme = "box-key-file" | "codefox-box-key";

interface LinkRowBase {
  /** Unique across the table. For `box-key-file` it is also the HKDF info string, so it never changes. */
  id: string;
  /** The sender, or the first of the pair for a `codefox-box-key` row. */
  from: AppId;
  to: AppId;
  /** Product id → the env key that product reads this link's secret from. A product with no entry reads none. */
  keys: Readonly<Record<string, string>>;
  /**
   * Set when Corsac's worker turns its end into rows at start (an agent with the key's digest, a webhook with the
   * secret): no bare secret is accepted there.
   */
  requires?: "service-agent";
}

interface BoxKeyFileLink extends LinkRowBase {
  scheme: "box-key-file";
  /** Where the sender posts, so the link works without a second paste: the sender's key, the path on the receiver. */
  url?: { key: string; path: string };
  /** Put before the derived value where the receiver's format wants one (`csk_`, `whsec_`). Public, not part of the HKDF. */
  prefix?: string;
  /** The end an operator sets alone: a hand-set value here beside a blank other end is a choice, not two ends that differ. */
  handSetEnd?: string;
  /**
   * The receiver's end works with no sender on the box, so `foxden init` writes it whenever the receiver is
   * installed. A sender added later then finds it holding its secret.
   */
  receiverAlone?: boolean;
}

interface CodefoxBoxKeyLink extends LinkRowBase {
  scheme: "codefox-box-key";
  /** The derivation label; both ends compute `deriveSubkey(CODEFOX_BOX_KEY, purpose)`. Several rows may share one. */
  purpose: string;
}

export type ProductLink = BoxKeyFileLink | CodefoxBoxKeyLink;

/** The suffix of each product's feed secret in Admin's `.env` (`FEED_SECRET_<SUFFIX>`, `<SUFFIX>_ORIGIN`); a product is on Admin's feed exactly when it has a row. */
export const FEED_SUFFIX: Partial<Record<AppId, string>> = {
  recall: "RECALL",
  fennec: "FENNEC",
  corsac: "CORSAC",
  pampas: "PAMPAS",
  pulse: "PULSE",
  communications: "COMMUNICATIONS",
  // Signs the LLM gateway too, not only the access feed and mirror.
  cape: "CAPE",
  library: "LIBRARY",
  growth: "GROWTH",
  sechura: "SECHURA",
};

/**
 * Manifest ids, as `tools/foxden/manifests/*.yaml` spell them (Arctic is `recall`). Keep the row order: the
 * installer's report and `SUITE_LINKS` follow it.
 */
export const PRODUCT_LINKS: readonly ProductLink[] = [
  { scheme: "box-key-file", id: "arctic->fennec", from: "recall", to: "fennec",
    keys: { recall: "CRM_WEBHOOK_SECRET", fennec: "ARCTIC_WEBHOOK_SECRET" },
    url: { key: "CRM_WEBHOOK_URL", path: "/api/webhooks/arctic" } },
  { scheme: "box-key-file", id: "corsac->fennec", from: "corsac", to: "fennec",
    keys: { corsac: "CODEFOX_EVENT_SECRET", fennec: "CORSAC_WEBHOOK_SECRET" },
    url: { key: "CODEFOX_EVENT_URL", path: "/api/webhooks/corsac" } },
  // One credential in both directions (Cape signs to Fennec, and Fennec's lookups and recording fetches use it back).
  { scheme: "box-key-file", id: "cape->fennec", from: "cape", to: "fennec",
    keys: { cape: "CAPE_FENNEC_SECRET", fennec: "CAPE_FENNEC_SECRET" } },
  // Fennec's API key for Corsac; the `url` is the origin it calls, so a box with no shared apex needs no paste either.
  { scheme: "box-key-file", id: "fennec->corsac", from: "fennec", to: "corsac",
    keys: { fennec: "CORSAC_API_KEY", corsac: "FENNEC_SERVICE_KEY" },
    url: { key: "CORSAC_ORIGIN", path: "" }, prefix: "csk_", handSetEnd: "fennec", requires: "service-agent" },
  // Corsac's public webhook system, not the suite event bridge above: its own endpoint, secret and signature header.
  { scheme: "box-key-file", id: "corsac-activity->fennec", from: "corsac", to: "fennec",
    keys: { corsac: "FENNEC_ACTIVITY_WEBHOOK_SECRET", fennec: "CORSAC_ACTIVITY_WEBHOOK_SECRET" },
    url: { key: "FENNEC_ACTIVITY_WEBHOOK_URL", path: "/api/webhooks/corsac/activity" }, prefix: "whsec_", handSetEnd: "fennec",
    requires: "service-agent" },
  // Arctic finds Library by LIBRARY_ORIGIN, so there is no URL key.
  { scheme: "box-key-file", id: "arctic->library", from: "recall", to: "library",
    keys: { recall: "LIBRARY_ARCTIC_SECRET", library: "LIBRARY_ARCTIC_SECRET" } },
  // Library finds Cape by CAPE_ORIGIN, so there is no URL key.
  { scheme: "box-key-file", id: "library->cape", from: "library", to: "cape",
    keys: { library: "LIBRARY_CAPE_SECRET", cape: "LIBRARY_CAPE_SECRET" } },
  // One secret per product, which signs its object requests to Library. `management` is Admin.
  ...(["corsac", "pampas", "communications", "fennec", "management", "pulse"] as const).map((app): BoxKeyFileLink => ({
    scheme: "box-key-file",
    id: `${app}-files->library`,
    from: app,
    to: "library",
    keys: { [app]: LIBRARY_FILES_SECRET_KEY, library: libraryFilesSecretKey(app) },
  })),
  // One secret in both directions, named for Fennec's end. Each finds the other by origin, so there is no URL key.
  { scheme: "box-key-file", id: "fennec->library", from: "fennec", to: "library",
    keys: { fennec: "LIBRARY_FENNEC_SECRET", library: "LIBRARY_FENNEC_SECRET" } },
  // Pampas reads its half from FENNEC_WEBSITE_SECRET. A Fennec secret set by hand beside a blank Pampas end is a
  // pairing made in Settings, a choice, not two ends that differ.
  { scheme: "box-key-file", id: "pampas->fennec", from: "pampas", to: "fennec",
    keys: { pampas: "FENNEC_WEBSITE_SECRET", fennec: "WEBSITE_WEBHOOK_SECRET" },
    url: { key: "FENNEC_ORIGIN", path: "" }, handSetEnd: "fennec", receiverAlone: true },
  // One secret in both directions, named for Corsac's end. Each finds the other by origin, so there is no URL key.
  { scheme: "box-key-file", id: "corsac->library", from: "corsac", to: "library",
    keys: { corsac: "LIBRARY_CORSAC_SECRET", library: "LIBRARY_CORSAC_SECRET" } },
  // One secret in both directions, named for Fennec's end. Each finds the other by origin, so there is no URL key.
  { scheme: "box-key-file", id: "communications->fennec", from: "communications", to: "fennec",
    keys: { communications: "CULPEO_FENNEC_SECRET", fennec: "CULPEO_FENNEC_SECRET" } },
  // Library's API key for Corsac: Corsac's worker turns its end into a Library agent holding the key, so a room's
  // document is the company's, not the person's whose key was pasted.
  { scheme: "box-key-file", id: "library->corsac", from: "library", to: "corsac",
    keys: { library: "CORSAC_API_KEY", corsac: "LIBRARY_SERVICE_KEY" },
    url: { key: "CORSAC_ORIGIN", path: "" }, prefix: "csk_", handSetEnd: "library", requires: "service-agent" },
  // Corsac's public webhook to Library, kept for its Library agent and found by Library's origin, so there is no URL
  // key.
  { scheme: "box-key-file", id: "corsac-webhook->library", from: "corsac", to: "library",
    keys: { corsac: "LIBRARY_WEBHOOK_SECRET", library: "CORSAC_WEBHOOK_SECRET" }, prefix: "whsec_", handSetEnd: "library",
    requires: "service-agent" },
  // Growth and Fennec: Growth mirrors Fennec's contacts, writes an unsubscribe back and puts sent and clicked on the
  // timeline, signed with one secret named for Fennec's end as `communications->fennec` is. Growth finds Fennec by
  // FENNEC_ORIGIN, which the suite writes beside it, so there is no URL key. Appended, so every row keeps its secret.
  { scheme: "box-key-file", id: "growth->fennec", from: "growth", to: "fennec",
    keys: { growth: "GROWTH_FENNEC_SECRET", fennec: "GROWTH_FENNEC_SECRET" } },
  // The same two keys as the `files:growth` row below, derived the other way.
  { scheme: "box-key-file", id: "growth-files->library", from: "growth", to: "library",
    keys: { growth: LIBRARY_FILES_SECRET_KEY, library: libraryFilesSecretKey("growth") } },
  // Pampas finds Growth by GROWTH_ORIGIN, so there is no URL key.
  { scheme: "box-key-file", id: "pampas->growth", from: "pampas", to: "growth",
    keys: { pampas: "GROWTH_PAMPAS_SECRET", growth: "GROWTH_PAMPAS_SECRET" } },
  // Growth's API key for Corsac: Corsac's worker turns its end into an agent holding the key, so a customer's
  // release is the company's.
  { scheme: "box-key-file", id: "growth->corsac", from: "growth", to: "corsac",
    keys: { growth: "CORSAC_API_KEY", corsac: "GROWTH_SERVICE_KEY" },
    url: { key: "CORSAC_ORIGIN", path: "" }, prefix: "csk_", handSetEnd: "growth", requires: "service-agent" },
  // One secret in both directions. Each finds the other by origin, so there is no URL key.
  { scheme: "box-key-file", id: "growth->cape", from: "growth", to: "cape",
    keys: { growth: "GROWTH_CAPE_SECRET", cape: "GROWTH_CAPE_SECRET" } },
  // One secret in both directions. Each finds the other by origin, so there is no URL key.
  { scheme: "box-key-file", id: "growth->communications", from: "growth", to: "communications",
    keys: { growth: "GROWTH_CULPEO_SECRET", communications: "GROWTH_CULPEO_SECRET" } },
  // Growth finds Arctic by RECALL_ORIGIN, so there is no URL key.
  { scheme: "box-key-file", id: "growth->arctic", from: "growth", to: "recall",
    keys: { growth: "GROWTH_ARCTIC_SECRET", recall: "GROWTH_ARCTIC_SECRET" } },
  { scheme: "box-key-file", id: "sechura-files->library", from: "sechura", to: "library",
    keys: { sechura: LIBRARY_FILES_SECRET_KEY, library: libraryFilesSecretKey("sechura") } },
  // One secret in both directions, named for Fennec's end. Each finds the other by origin, so there is no URL key.
  { scheme: "box-key-file", id: "sechura->fennec", from: "sechura", to: "fennec",
    keys: { sechura: "SECHURA_FENNEC_SECRET", fennec: "SECHURA_FENNEC_SECRET" } },
  // One secret in both directions. Each finds the other by origin, so there is no URL key.
  { scheme: "box-key-file", id: "pampas->sechura", from: "pampas", to: "sechura",
    keys: { pampas: "PAMPAS_SECHURA_SECRET", sechura: "PAMPAS_SECHURA_SECRET" } },
  // Sechura's API key for Corsac: Corsac's worker turns its end into an agent holding the key, so a document sent
  // from a record comes from a template shared with the organisation.
  { scheme: "box-key-file", id: "sechura->corsac", from: "sechura", to: "corsac",
    keys: { sechura: "CORSAC_API_KEY", corsac: "SECHURA_SERVICE_KEY" },
    url: { key: "CORSAC_ORIGIN", path: "" }, prefix: "csk_", handSetEnd: "sechura", requires: "service-agent" },
  // One secret in both directions. Each finds the other by origin, so there is no URL key.
  { scheme: "box-key-file", id: "communications->sechura", from: "communications", to: "sechura",
    keys: { communications: "CULPEO_SECHURA_SECRET", sechura: "CULPEO_SECHURA_SECRET" } },
  // One secret in both directions. Each finds the other by origin, so there is no URL key.
  { scheme: "box-key-file", id: "arctic->sechura", from: "recall", to: "sechura",
    keys: { recall: "ARCTIC_SECHURA_SECRET", sechura: "ARCTIC_SECHURA_SECRET" } },

  // Computed by each product from `CODEFOX_BOX_KEY` (`suiteLink`); `keys` are the hand-wired spellings that win.
  // Admin's access feed, link report, MCP audit rail and LLM gateway: one secret per product.
  ...Object.entries(FEED_SUFFIX).map(([app, suffix]): CodefoxBoxKeyLink => ({
    scheme: "codefox-box-key",
    id: `feed:${app}`,
    purpose: `feed:${app}`,
    from: app as AppId,
    to: "management",
    keys: { [app]: "CODEFOX_AUTH_FEED_SECRET", management: `FEED_SECRET_${suffix}` },
  })),
  // The bug-report button: every product signs with one secret the bug intake verifies.
  ...([
    "recall", "fennec", "corsac", "pampas", "management", "library",
    "growth",
    "sechura",
  ] as const).map((app): CodefoxBoxKeyLink => ({
    scheme: "codefox-box-key",
    id: `bug-intake:${app}`,
    purpose: "bug-intake",
    from: app,
    to: "pulse",
    keys: { [app]: "PULSE_BUG_INTAKE_SECRET", pulse: "BUG_INTAKE_SECRET" },
  })),
  // Every product's file bytes, kept in Library: the same keys as the `-files->library` rows above, derived the other way.
  ...LIBRARY_OBJECT_APPS.map((app): CodefoxBoxKeyLink => ({
    scheme: "codefox-box-key",
    id: filesLinkPurpose(app),
    purpose: filesLinkPurpose(app),
    from: app,
    to: "library",
    keys: { [app]: LIBRARY_FILES_SECRET_KEY, library: libraryFilesSecretKey(app) },
  })),
  { scheme: "codefox-box-key", id: "handoff:fennec-pulse", purpose: "handoff:fennec-pulse", from: "fennec", to: "pulse",
    keys: { fennec: "PULSE_HANDOFF_SECRET", pulse: "FENNEC_HANDOFF_SECRET" } },
  // Same two keys as `arctic->fennec` above, derived the other way; the installer's value, when written, is an explicit key and wins.
  { scheme: "codefox-box-key", id: "webhook:recall-fennec", purpose: "webhook:recall-fennec", from: "recall", to: "fennec",
    keys: { recall: "CRM_WEBHOOK_SECRET", fennec: "ARCTIC_WEBHOOK_SECRET" } },
  // Same two keys as `corsac->fennec` above.
  { scheme: "codefox-box-key", id: "events:corsac-fennec", purpose: "events:corsac-fennec", from: "corsac", to: "fennec",
    keys: { corsac: "CODEFOX_EVENT_SECRET", fennec: "CORSAC_WEBHOOK_SECRET" } },
  // Only Fennec's end has a key here: Pampas' half is `pampas->fennec` above, or a pairing kept in its database.
  { scheme: "codefox-box-key", id: "website:pampas-fennec", purpose: "website:pampas-fennec", from: "pampas", to: "fennec",
    keys: { fennec: "WEBSITE_WEBHOOK_SECRET" } },
];

/** The rows one scheme mints, in table order. */
export function linksByScheme<S extends LinkScheme>(scheme: S): readonly Extract<ProductLink, { scheme: S }>[] {
  return PRODUCT_LINKS.filter((l): l is Extract<ProductLink, { scheme: S }> => l.scheme === scheme);
}
