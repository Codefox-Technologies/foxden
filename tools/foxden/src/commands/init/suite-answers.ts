/** What `foxden install` writes for the two suite-wide answers: who manages people, and how AI runs.
 *
 * Each is asked once for the whole install and applied product by product from what that product's manifest declares,
 * never from a product list here. A product the answer cannot reach is skipped WITH its reason, which the review screen
 * prints beside the `.env` step, so nothing is silently left out. An existing value is never replaced: a re-run on a box
 * that already says something keeps it and says so.
 *
 * Pure: no filesystem, no runner. Fennec's people answer is the exception that stays in `pairingFor` (its refusal of a
 * conflicting value predates this and is pinned by tests); every other product comes through here. */

import { effectiveValue } from "../../env/parse.ts";
import type { Manifest } from "../../manifest/schema.ts";
import { detectAiProvider, type AiProviderId } from "@codefox/shared/ai/providers.ts";
import { isAdminConnected } from "@codefox/shared/ai/mode.ts";
import type { Answers } from "./steps.ts";

/** The slice of a product input this module reads. */
export interface SettingsInput {
  manifest: Manifest;
  facts: { envValues: Record<string, string> };
}

/** What to write per product id, and why anything was left out (one sentence each). */
export interface SuiteSettings {
  keys: Record<string, Record<string, string>>;
  notes: Record<string, string[]>;
}

/** The people key a product's env spells: Culpeo's is its own word. */
const PEOPLE_KEYS = ["PEOPLE_MANAGED_BY", "STAFF_MANAGED_BY"] as const;

/** Whether a manifest declares this key, as a row or as an operator-set name. */
export function declaresKey(manifest: Manifest, key: string): boolean {
  return manifest.env.some((row) => row.key === key) || manifest.unmanaged.includes(key);
}

/** The key through which this product takes its people from Admin, or null when it has none. */
export function peopleKeyOf(manifest: Manifest): (typeof PEOPLE_KEYS)[number] | null {
  return PEOPLE_KEYS.find((key) => declaresKey(manifest, key)) ?? null;
}

const held = (env: Record<string, string>, key: string): string | undefined => {
  const value = effectiveValue(env[key] ?? "");
  return value === "" ? undefined : value;
};

function addNote(out: SuiteSettings, id: string, line: string): void {
  (out.notes[id] ??= []).push(line);
}

/** Why a product with no people key is not part of the answer, or null when it is (or is Admin itself). */
function peopleExemption(manifest: Manifest): string | null {
  if (manifest.id === "management") return null;
  if (manifest.id === "recall") {
    return "Arctic's membership is already Admin's whenever it is paired (MEMBERSHIP_ADMIN_URL), so there is nothing to choose";
  }
  return null;
}

/**
 * The `people` answer for every installed product except Fennec (whose answer `pairingFor` writes). `admin` writes
 * `PEOPLE_MANAGED_BY=admin` (or Culpeo's `STAFF_MANAGED_BY=admin`) and, where the product reads it,
 * `ACCESS_ENFORCEMENT=enforce`: some refuse to boot without it, and none turns away a person Admin removed or
 * suspended short of it. `own` writes nothing: a blank key already means the
 * product's own People page.
 *
 * `paired` is the set of product ids this run pairs with Admin (they get the issuer and feed secret admin mode needs).
 * A product not in it, one that already holds a people value, or one whose `ACCESS_ENFORCEMENT` the operator set to
 * something else is skipped with the reason: enforcing before reading a shadow log is how Fennec once locked out its
 * whole team, so an existing setting is never changed on an operator's behalf.
 */
export function peopleFor(inputs: readonly SettingsInput[], people: string, paired: ReadonlySet<string>): SuiteSettings {
  const out: SuiteSettings = { keys: {}, notes: {} };
  for (const { manifest, facts } of inputs) {
    if (manifest.id === "fennec") continue;
    const key = peopleKeyOf(manifest);
    const exempt = peopleExemption(manifest);
    if (exempt !== null) addNote(out, manifest.id, `people: ${exempt}`);
    if (key === null) continue;
    const now = held(facts.envValues, key);
    if (people !== "admin") {
      if (now === "admin") addNote(out, manifest.id, `people: ${key} is already admin and stays so; change it with \`foxden settings set ${key} <word> --product ${manifest.id}\``);
      continue;
    }
    if (now !== undefined) {
      addNote(out, manifest.id, `people: ${key} is already ${now}; kept`);
      continue;
    }
    if (!paired.has(manifest.id)) {
      addNote(out, manifest.id, `people: ${manifest.title} is not paired with Admin by this installer, and ${key}=admin without the pairing keys refuses to boot; left on its own People page`);
      continue;
    }
    // Admin's switch ends a removed or suspended person's sessions only under enforce, whatever the people key is called.
    const needsEnforce = declaresKey(manifest, "ACCESS_ENFORCEMENT");
    const enforcement = held(facts.envValues, "ACCESS_ENFORCEMENT");
    if (needsEnforce && enforcement !== undefined && enforcement !== "enforce") {
      addNote(out, manifest.id, `people: ${manifest.title}'s ACCESS_ENFORCEMENT is ${enforcement}, and Admin-managed people needs enforce; left on its own People page. Read its shadow log, then \`foxden settings set ACCESS_ENFORCEMENT enforce ${manifest.word}\` and ${key} admin`);
      continue;
    }
    out.keys[manifest.id] = { [key]: "admin", ...(needsEnforce ? { ACCESS_ENFORCEMENT: "enforce" } : {}) };
  }
  return out;
}

/** Admin reads each vendor's key under that vendor's own name (its env schema), not `AI_API_KEY`. */
const ADMIN_VENDOR_KEY: Partial<Record<AiProviderId, string>> = {
  anthropic: "ANTHROPIC_API_KEY",
  openai: "OPENAI_API_KEY",
  google: "GEMINI_API_KEY",
  groq: "GROQ_API_KEY",
  xai: "XAI_API_KEY",
  openrouter: "OPENROUTER_API_KEY",
};

/** The product's AI rides Codefox Admin's gateway: a service whose Admin mode is the feed secret (the suite's one AI
 * rule, `@codefox/shared/ai/mode.ts`). Read off the manifest, never a product list. */
export function usesAdminAi(manifest: Manifest): boolean {
  return (manifest.services ?? []).some((s) => s.sovereignty.codefoxOperated?.envKeys?.includes("CODEFOX_AUTH_FEED_SECRET"));
}

/** The AI mode an install runs in: what was said, else a key means `key`, else Admin's gateway (nothing written). */
export function aiModeOf(answers: Answers): "gateway" | "key" | "off" {
  const said = answers.aiMode ?? "";
  if (said === "gateway" || said === "key" || said === "off") return said;
  return (answers.aiApiKey ?? "") === "" ? "gateway" : "key";
}

/**
 * The `aiMode` / `aiApiKey` answers as `.env` keys. A product's AI goes only through Codefox Admin's gateway, or it is
 * off: no product is ever given a key or a model. Throws (with the flag to fix it) on what cannot work: a key under
 * `off`, `key` without a key, a key whose provider cannot be told from its shape, and a key with no Admin in this
 * install to hold it.
 *
 *  - No key: nothing is written. A product with AI that is not already connected to Admin, in an install without
 *    Admin, says that its AI stays off until it is.
 *  - Admin in this install, key given: the key feeds Admin's gateway under that vendor's own variable, and the products
 *    get nothing.
 */
export function aiFor(inputs: readonly SettingsInput[], answers: Answers): SuiteSettings {
  const out: SuiteSettings = { keys: {}, notes: {} };
  const mode = aiModeOf(answers);
  const key = (answers.aiApiKey ?? "").trim();
  if (mode === "off" && key !== "") {
    throw new Error("foxden install: --ai-mode off with an AI key: choose one. Drop the key, or use --ai-mode key.");
  }
  if (mode === "key" && key === "") {
    throw new Error("foxden install: --ai-mode key needs the key: --ai-api-key-file <path> or FOXDEN_AI_API_KEY.");
  }
  const admin = inputs.find((i) => i.manifest.id === "management");
  if (key === "") {
    if (admin === undefined && mode !== "off") {
      for (const { manifest, facts } of inputs) {
        if (!usesAdminAi(manifest)) continue;
        if (isAdminConnected(Object.fromEntries(Object.entries(facts.envValues).map(([k, v]) => [k, effectiveValue(v)])), ["CODEFOX_AUTH_FEED_SECRET"])) continue;
        addNote(out, manifest.id, `AI: off until ${manifest.title} is connected to Codefox Admin, whose gateway runs every app's AI`);
      }
    }
    return out;
  }
  if (admin === undefined) {
    throw new Error(
      "foxden install: an AI key is held only by Codefox Admin's gateway, and Admin is not in this install. " +
        "Drop the key (AI stays off), or install Admin with the apps and give it the key.",
    );
  }

  const found = detectAiProvider({ key });
  if (!found.ok) {
    throw new Error(
      "foxden install: the provider of this AI key cannot be told from its shape. Use a key with its vendor's own prefix, " +
        "or paste it on the console's AI gateway page (/usage, Keys) after the install.",
    );
  }

  const name = ADMIN_VENDOR_KEY[found.provider];
  if (name === undefined || !declaresKey(admin.manifest, name)) {
    throw new Error(
      `foxden install: Admin's gateway has no environment variable for a ${found.provider} key. ` +
        "Install without it, then paste it on the console's AI gateway page (/usage, Keys), which places it by its shape.",
    );
  }
  if (held(admin.facts.envValues, name) !== undefined) {
    addNote(out, admin.manifest.id, `AI: ${name} is already set; kept`);
  } else {
    out.keys[admin.manifest.id] = { [name]: key };
  }
  for (const input of inputs) {
    if (input.manifest.id !== "management" && usesAdminAi(input.manifest)) {
      addNote(out, input.manifest.id, "AI: through Admin's gateway, which holds the key; nothing written here");
    }
  }
  return out;
}
