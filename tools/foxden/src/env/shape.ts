/**
 * What a value has to LOOK like: the write-side half of PRD §4.4 (preflight
 * before mutate).
 * `config set` judged the key and never the value, so `set TAG "not a sha"` was
 * accepted, written, and discovered at the next `restart` from a pull failure:
 * having already overwritten the tag that was working. The box updater has
 * gated the same value on `^[0-9a-f]{40}$` since it shipped (threat model §5);
 * this is that rule stated once, at the write, for every key a manifest gives a
 * shape.
 * A shape is a REFUSAL, never a repair: nothing here trims, lower-cases or adds
 * a scheme. The value the operator typed is the value written, or no write at
 * all: a `.env` silently different from what was asked for is worse than an
 * error. `manifest/schema.ts` decides which rows carry one; a row without a
 * shape is unshaped and accepts anything (the 135 unmanaged keys, and every
 * prompted row whose provider owns the format).
 */

/** Shapes a `prompted`/`optional` row may declare. Deliberately NOT the
 * `derived` row's enum: that one names shapes `init` knows how to BUILD, and
 * widening it would let a manifest ask for a derivation nothing implements.
 * The manifest schema builds its `z.enum` from this array, so the two cannot
 * drift into a shape a manifest may declare and nothing checks. */
/** `PEOPLE_MANAGED_BY` per product: `admin` or that product's own word; its env schema refuses anything else at boot. */
const PEOPLE_SHAPES = [
  "admin-or-fennec", "admin-or-corsac", "admin-or-pampas", "admin-or-cape", "admin-or-library",
  "admin-or-growth",
  "admin-or-sechura",
] as const;

export const VALUE_SHAPES = ["domain", "https-url", "email", "sha40-or-latest", "port", "flag01", "presence", "whole-number", "captcha-provider", "twilio-region", ...PEOPLE_SHAPES] as const;

export type ValueShape = (typeof VALUE_SHAPES)[number];

/** What the shape wants, in the operator's words. A refusal is this plus what
 * is wrong with what was typed: never the typed value itself, since a shaped
 * row can be a secret and a refusal often lands on a shared screen. */
export const SHAPE_HINT: Record<ValueShape, string> = {
  domain: "a bare domain, no scheme, no path, no port (crm.example.com)",
  "https-url": "an https:// URL (https://crm.example.com)",
  email: "an email address (ops@example.com)",
  "sha40-or-latest": "a 40-character commit sha, or `latest`",
  port: "a TCP port, 1-65535",
  flag01: "`1` to turn it on or `0` to turn it off",
  presence: "any value turns it on; clear the setting to turn it off",
  "whole-number": "a whole number of 0 or more, digits only (5)",
  "captcha-provider": "`turnstile` (Cloudflare Turnstile) or `hcaptcha`",
  "twilio-region": "a Twilio region its account can be homed in: `us1`, `ie1` or `au1`",
  ...(Object.fromEntries(
    PEOPLE_SHAPES.map((s) => [s, `\`admin\` (Codefox Admin manages the people) or \`${s.slice(9)}\` (the app's own People page)`]),
  ) as Record<(typeof PEOPLE_SHAPES)[number], string>),
};

/** A hostname label: letters, digits and inner hyphens. */
const LABEL = /^[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?$/;

function domainProblem(value: string): string | null {
  // The scheme is the mistake that motivated this: `CODEFOX_APEX=https://x`
  // builds `https://crm.https://x` in `originFor`, which resolves to nothing
  // and fails as a network error three layers away.
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) return "it carries a scheme";
  if (value.includes("/")) return "it carries a path";
  if (value.includes(":")) return "it carries a port";
  const labels = value.split(".");
  if (labels.length < 2) return "it is a single label, not a domain";
  if (!labels.every((l) => LABEL.test(l))) return "it is not a hostname";
  return null;
}

/** The problem with `value` under `shape`, or null when it fits. Never throws:
 * a blank value is the caller's business (`unset`), not a shape failure. */
export function shapeProblem(shape: ValueShape, value: string): string | null {
  if (value.trim() === "") return null;
  switch (shape) {
    case "domain":
      return domainProblem(value);
    case "https-url": {
      let url: URL;
      try {
        url = new URL(value);
      } catch {
        return "it is not a URL";
      }
      return url.protocol === "https:" ? null : `its scheme is ${url.protocol.replace(":", "")}, not https`;
    }
    case "email": {
      const at = value.indexOf("@");
      if (at <= 0 || at !== value.lastIndexOf("@")) return "it is not one local@domain pair";
      return domainProblem(value.slice(at + 1)) === null ? null : "its domain is not a hostname";
    }
    case "sha40-or-latest":
      if (value === "latest" || /^[0-9a-f]{40}$/.test(value)) return null;
      // The near miss: a truncated sha pasted from a short ref, is worth
      // naming; anything else is a mutable tag, which is the thing the pin
      // exists to stop. The length is not the value, so this says nothing a
      // shaped secret would mind.
      return /^[0-9a-f]+$/.test(value) ? `it is ${value.length} hex characters, not 40` : "it is not a commit sha";
    case "port": {
      if (!/^[0-9]{1,5}$/.test(value)) return "it is not a number";
      const port = Number(value);
      return port >= 1 && port <= 65535 ? null : "it is outside 1-65535";
    }
    // The updater's own reading: `entrypoint.sh` turns the loop on only for
    // a literal `1`, so `true` or `yes` is silently off; `config.sh` refuses
    // a non-digit number at startup, so `5GB` is an updater that will not start.
    case "flag01":
      return value === "0" || value === "1" ? null : "it is not 0 or 1";
    // A presence-checked lever (a kill switch): any value at all is ON, the
    // string "false" disables too, on purpose, so a garbage value fails safe:
    // and only clearing the key turns it back off. Nothing to refuse here.
    case "presence":
      return null;
    case "whole-number":
      return /^[0-9]+$/.test(value) ? null : "it is not a whole number";
    // Pampas' env schema refuses any other provider at boot.
    case "captcha-provider":
      return value === "turnstile" || value === "hcaptcha" ? null : "it is neither turnstile nor hcaptcha";
    // Cape's env schema refuses any other at boot (TWILIO_ACCOUNT_REGIONS): Twilio's processing regions.
    case "twilio-region":
      return ["us1", "ie1", "au1"].includes(value) ? null : "it is not us1, ie1 or au1";
    default: {
      const own = shape.slice("admin-or-".length);
      return value === "admin" || value === own ? null : `it is neither admin nor ${own}`;
    }
  }
}

/** The whole refusal line for one key, or null. One spelling, so `set`,
 * `import` and `edit` word it the same way. */
export function shapeRefusal(key: string, shape: ValueShape, value: string): string | null {
  const problem = shapeProblem(shape, value);
  if (problem === null) return null;
  return `${key} wants ${SHAPE_HINT[shape]}; ${problem}.`;
}
