/**
 * Where a value comes from: the typed reader of `sources.json`.
 *
 * An agent driving foxden used to meet a wall of names (`APP_SECRET`, `GOOGLE_CLIENT_ID`, `UPDATER_REGISTRY_TOKEN`)
 * with nothing saying which ones it could leave to foxden, which it could decide alone, and which only the person
 * could fetch from a provider's console. So it asked the person for all of them. This answers each one: who supplies
 * it, where it is found, the steps at the provider, where to look before asking, and what blank does.
 *
 * One file, three readers: `foxden install --answers`, `foxden settings list --json` (`KeyFacts.source`) and the docs portal's
 * settings reference. `tests/unit/env-sources.test.ts` holds every manifest row to an answer here, so a new prompted
 * key cannot ship without saying where it comes from.
 */
import catalogue from "./sources.json";
import type { EnvRow, Manifest } from "../manifest/schema.ts";

/** foxden makes or works it out; an agent can decide it alone; only the person can produce it. */
export type Who = "foxden" | "agent" | "person";

export interface ValueSource {
  who: Who;
  /** One sentence: what the value is and where it comes from. */
  from: string;
  /** The provider page where a person makes it. */
  url?: string;
  /** What to do there, in order. */
  steps?: readonly string[];
  /** Where to look before asking anyone: the environment, a signed-in CLI, a server that already holds it. */
  lookFirst?: readonly string[];
  /** What leaving it empty does: an agent may skip a value whose blank is harmless. */
  blank?: string;
  /** The answer a choice takes when nothing gives one. */
  default?: string;
}

type Kind = EnvRow["kind"] | "unmanaged";

const ANSWERS = catalogue.answers as Readonly<Record<string, ValueSource>>;
const KINDS = catalogue.kinds as Readonly<Record<Kind, ValueSource>>;

/** The source of one `foxden install` answer, by its id (`googleClientId`), or null for an id the catalogue lacks. */
export function answerSource(id: string): ValueSource | null {
  return ANSWERS[id] ?? null;
}

/**
 * The source of one key in a product's `.env`: a prompted row by the answer it takes, any other by its kind. Null for
 * a key the product does not read.
 */
export function keySource(manifest: Manifest, key: string): ValueSource | null {
  const row = manifest.env.find((r) => r.key === key);
  if (row) {
    if (row.kind === "prompted" && row.answerKey !== undefined) {
      const answer = answerSource(row.answerKey);
      if (answer) return answer;
    }
    return KINDS[row.kind];
  }
  return manifest.unmanaged.includes(key) ? KINDS.unmanaged : null;
}
