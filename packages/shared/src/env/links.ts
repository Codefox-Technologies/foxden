/**
 * Which product links to which: the one table.
 *
 * Two readers used to describe the same links separately. `tools/foxden/src/links.ts`
 * (the installer's wiring) and `./suite.ts` (`SUITE_LINKS`, the products' own
 * resolution) each carried a list of links, the products on each end and the env
 * key each end reads. This file holds that descriptive half once; both read it.
 *
 * What is NOT here, on purpose: how a secret is derived. The two schemes stay
 * separate and byte-for-byte as they shipped,
 * because a derived secret that changes is a link that breaks on a live box:
 *
 * - `box-key-file`: the installer reads `/etc/foxden/box.key`, derives with HKDF
 *   (salt `foxden/links/v1`, info = the row's `id`) and writes the value into both
 *   products' `.env`. The code is `deriveLinkSecret` in `tools/foxden/src/links.ts`.
 * - `codefox-box-key`: each product computes `deriveSubkey(CODEFOX_BOX_KEY, purpose)`
 *   itself (`./suite.ts`, `suiteLink`), and the hand-wired key it used to read wins.
 *
 * Dependency-free (a type-only import, and `../storage/library-apps.ts`, which is
 * dependency-free too), so `tools/foxden` can read it without zod. `packages/shared/tests/link-table.test.ts` and
 * `tools/foxden/tests/unit/link-table.test.ts` fail a reader that restates a row.
 */

import type { AppId } from "../contracts/events.ts";
import { LIBRARY_FILES_SECRET_KEY, LIBRARY_OBJECT_APPS, filesLinkPurpose, libraryFilesSecretKey } from "../storage/library-apps.ts";

export type LinkScheme = "box-key-file" | "codefox-box-key";

interface LinkRowBase {
  /** Unique across the table. For `box-key-file` it is also the HKDF info string, so it never changes. */
  id: string;
  /** The sender, or for a `codefox-box-key` row the first of the pair (the order `SuiteLinkSpec.apps` has always had). */
  from: AppId;
  to: AppId;
  /** Product id → the env key that product reads this link's secret from. A product with no entry reads none. */
  keys: Readonly<Record<string, string>>;
  /**
   * Set on a link whose Corsac end is not a value Corsac compares but one its worker turns into rows at start (a
   * service agent with the key's digest, a webhook with the secret): no bare secret is accepted there.
   */
  requires?: "service-agent";
}

export interface BoxKeyFileLink extends LinkRowBase {
  scheme: "box-key-file";
  /** Where the sender posts, so the link works without a second paste: the sender's key, the path on the receiver. */
  url?: { key: string; path: string };
  /** Put before the derived value where the receiver's format wants one (`csk_`, `whsec_`). Public, not part of the HKDF. */
  prefix?: string;
  /** The end an operator sets alone: a hand-set value here beside a blank other end is a choice, not two ends that differ. */
  handSetEnd?: string;
  /**
   * The receiver's end works with no sender on the box, so `foxden init` writes it (the derived value) whenever the
   * receiver is installed. Fennec's website webhook takes the company's own site form and the partner portal's
   * uploads as well as Pampas' leads; a Pampas added later then finds Fennec's end already holding its secret.
   */
  receiverAlone?: boolean;
}

export interface CodefoxBoxKeyLink extends LinkRowBase {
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
  // First minted to sign Cape's summaries through the LLM gateway (stage 10),
  // as Pampas' first was; now its access feed and mirror too.
  cape: "CAPE",
  library: "LIBRARY",
};

/**
 * Every product-to-product link on a box. Manifest ids, as `tools/foxden/manifests/*.yaml` and the registry spell
 * them (Arctic is `recall`). Row order is kept: the installer's report order and `SUITE_LINKS`' order both follow it.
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
  // Library's brain (call notes): Arctic signs meetings shared with the org to Library. Arctic finds Library by
  // LIBRARY_ORIGIN, which the suite writes beside it, so there is no URL key.
  { scheme: "box-key-file", id: "arctic->library", from: "recall", to: "library",
    keys: { recall: "LIBRARY_ARCTIC_SECRET", library: "LIBRARY_ARCTIC_SECRET" } },
  // Library's brain (phone calls filed, H14): Library reads the notes of a call Cape said had ended. Library finds Cape
  // by CAPE_ORIGIN, which the suite writes beside it, so there is no URL key.
  { scheme: "box-key-file", id: "library->cape", from: "library", to: "cape",
    keys: { library: "LIBRARY_CAPE_SECRET", cape: "LIBRARY_CAPE_SECRET" } },
  // Every product's files live in Library: one secret per moved product, which
  // it signs its object requests with. Found by LIBRARY_ORIGIN, as above. `management` is Admin (the gateway's files).
  ...(["corsac", "pampas", "communications", "fennec", "management"] as const).map((app): BoxKeyFileLink => ({
    scheme: "box-key-file",
    id: `${app}-files->library`,
    from: app,
    to: "library",
    keys: { [app]: LIBRARY_FILES_SECRET_KEY, library: libraryFilesSecretKey(app) },
  })),
  // Library and Fennec (client spaces, documents, deal rooms, and the brain asking whose call it is, H15): one secret
  // in both directions, named for Fennec's as `cape->fennec` is for Cape's (Fennec signs its companies and documents to
  // Library; Library's lookups and room events use it back). Each finds the other by the origin the suite writes beside
  // it (Fennec's LIBRARY_ORIGIN, Library's FENNEC_ORIGIN), so there is no URL key. Last, so the rows above keep their order.
  { scheme: "box-key-file", id: "fennec->library", from: "fennec", to: "library",
    keys: { fennec: "LIBRARY_FENNEC_SECRET", library: "LIBRARY_FENNEC_SECRET" } },
  // Website leads: Pampas signs each form's lead to Fennec's website webhook. Pampas reads its half from
  // FENNEC_WEBSITE_SECRET (an env pairing, beside one an Owner makes in Settings); the `url` is the origin it posts to.
  // A Fennec secret set by hand beside a blank Pampas end is the Settings pairing, a choice, not two ends that differ.
  { scheme: "box-key-file", id: "pampas->fennec", from: "pampas", to: "fennec",
    keys: { pampas: "FENNEC_WEBSITE_SECRET", fennec: "WEBSITE_WEBHOOK_SECRET" },
    url: { key: "FENNEC_ORIGIN", path: "" }, handSetEnd: "fennec", receiverAlone: true },
  // Library and Corsac (signed documents shown in rooms by reference, and filed): one secret in both directions, named
  // for Corsac's as `fennec->library` is for Fennec's (Corsac files its signed documents to Library; Library's room
  // views and its fetch of the sealed PDF use it back). Each finds the other by the origin the suite writes beside it
  // (Corsac's LIBRARY_ORIGIN, Library's CORSAC_ORIGIN), so there is no URL key. Last, so the rows above keep their order.
  { scheme: "box-key-file", id: "corsac->library", from: "corsac", to: "library",
    keys: { corsac: "LIBRARY_CORSAC_SECRET", library: "LIBRARY_CORSAC_SECRET" } },
  // Culpeo and Fennec (FNC-550): Culpeo asks who a visitor is and opens a lead from a conversation, signed with one
  // secret named for Fennec's end as `cape->fennec` is. Culpeo finds Fennec by FENNEC_ORIGIN, which the suite writes
  // beside it, so there is no URL key. Appended, so every row above keeps its derived secret.
  { scheme: "box-key-file", id: "communications->fennec", from: "communications", to: "fennec",
    keys: { communications: "CULPEO_FENNEC_SECRET", fennec: "CULPEO_FENNEC_SECRET" } },
  // Library's API key for Corsac, as `fennec->corsac` is Fennec's: Corsac's worker turns its end into a
  // Vulpes Library agent holding the key, so a room's document is the company's (and filed in Library), not the
  // person's whose key was pasted. The `url` is the origin Library calls. Appended, so every row above keeps its secret.
  { scheme: "box-key-file", id: "library->corsac", from: "library", to: "corsac",
    keys: { library: "CORSAC_API_KEY", corsac: "LIBRARY_SERVICE_KEY" },
    url: { key: "CORSAC_ORIGIN", path: "" }, prefix: "csk_", handSetEnd: "library", requires: "service-agent" },
  // Corsac's public webhook to Library's /api/webhooks/corsac, as `corsac-activity->fennec` is Fennec's:
  // Corsac's worker keeps it for its Vulpes Library agent, found by Library's origin, so there is no URL key. A room's
  // signed document opens it in seconds instead of on Library's reconcile timer. Appended, so every row keeps its secret.
  { scheme: "box-key-file", id: "corsac-webhook->library", from: "corsac", to: "library",
    keys: { corsac: "LIBRARY_WEBHOOK_SECRET", library: "CORSAC_WEBHOOK_SECRET" }, prefix: "whsec_", handSetEnd: "library",
    requires: "service-agent" },

  // ---- Computed by each product from `CODEFOX_BOX_KEY` (`suiteLink`); `keys` are the hand-wired spellings that win ----
  // Admin's access feed, link report, MCP audit rail and LLM gateway: one secret per product.
  ...Object.entries(FEED_SUFFIX).map(([app, suffix]): CodefoxBoxKeyLink => ({
    scheme: "codefox-box-key",
    id: `feed:${app}`,
    purpose: `feed:${app}`,
    from: app as AppId,
    to: "management",
    keys: { [app]: "CODEFOX_AUTH_FEED_SECRET", management: `FEED_SECRET_${suffix}` },
  })),
  // The bug-report button: every product signs with one secret Pulse verifies.
  ...(["recall", "fennec", "corsac", "pampas", "management", "library"] as const).map((app): CodefoxBoxKeyLink => ({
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
