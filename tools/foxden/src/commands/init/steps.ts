/** The `foxden init` wizard's step registry and the one resolution path every answer takes (plan T7; PRD §4.2, §4.5, §4.6, §7).
 * §4.2: a flag can do everything the wizard does: each step declares its flag, `FOXDEN_*` var and `foxden.yaml` key
 *   beside its prompt, and tests/unit/steps.test.ts fails CI on a prompt with no non-interactive spelling.
 * §4.5: never prompt for a secret on a flag: a secret's flag is `--<key>-file`, never `--<key> <value>` (argv lands
 *   in shell history and `ps`). Secrets come from a TTY with echo off, a file, or `FOXDEN_<KEY>`; foxden.yaml refuses them.
 * §4.6 resolution: flag → env → `--env-file` → foxden.yaml → prompt; the live environment wins over the file, as over
 *   a docker `.env`. A non-interactive value failing `validate` errors with the fix, never falls through to a prompt.
 * The steps are install.sh:121-139's set, same order, defaults, confirm loop. `appliesTo`/`stepsForSelection` ask only
 * what a selected manifest needs (product step: select-products.ts).
 * With Admin in the install (product owner) a person is asked two things, the web address and their
 * email: Admin's setup link is the way in, so sign-in, mail, Google, Microsoft, AI, the registry and off-site backups
 * all wait behind the one extras question, and every one of them is still a flag, a variable and a foxden.yaml key. */

import { RESEND_KEY, sendingDomain } from "../email.ts";
import { isFreeMailDomain } from "@codefox/shared/tenancy/domains.ts";
import { readEnvValues } from "../../env/parse.ts";
import { randomBytes } from "node:crypto";
import { cancelled, clackAsk, sayTaken, takingRecommended, type Choice } from "../../term/ask.ts";
import type { Manifest } from "../../manifest/schema.ts";
import { parse as parseYaml } from "yaml";
import { parseEnvDump } from "../../env/dump.ts";
import type { FsPort } from "../../ports/fs.ts";
import type { Capabilities } from "../../term/capabilities.ts";
import { didYouMean } from "../../term/usage.ts";
import { defaultStreams } from "../../term/streams.ts";
import { STEP_SUITE_FACT, SUITE_ENV_PATH } from "../../suite-record.ts";
import { detectAiProvider } from "@codefox/shared/ai/providers.ts";
import { peopleKeyOf } from "./suite-answers.ts";

/** The operator asked to go back one prompted step. */
export const BACK = Symbol("foxden.back");
/** The operator pressed ^C (clack's cancel). */
export const CANCEL = Symbol("foxden.cancel");

export type PromptOutcome = string | typeof BACK | typeof CANCEL;

export type FlagKind = "value" | "file";

export interface InitStep {
  /** Also the answers key and the foxden.yaml key. */
  id: string;
  title: string;
  /** §4.2: the non-interactive spelling. Secret steps name a FILE flag (§4.5), the value never appears in argv. */
  flag: string;
  flagKind: FlagKind;
  configKey: string;
  envVar: string;
  secret?: boolean;
  /** Blank is an acceptable final answer (install.sh's ANTHROPIC_API_KEY). */
  optional?: boolean;
  /** The answer NAMES A FILE ON THE BOX, not a value and not a file to read
   * here. Over `--host` the two machines have different filesystems, and an
   * operator answering with a path on their own Mac had it written verbatim
   * into the box's `.env` (and the file created on the box under `/Users/…`).
   * `resolveBoxPathAnswers` (box-path.ts) settles which side a path means
   * before the plan is built; `defaultValue` is the box path it copies to. */
  boxPath?: boolean;
  defaultValue?: string;
  /** On a terminal, take `defaultValue` (or what `derive` gives, or what `generate` makes) without asking: a setting
   * almost nobody changes. A flag, env var or foxden.yaml still sets it, and the answer is printed, so it is never a
   * hidden choice. */
  quiet?: boolean;
  /** A `quiet` step's value worked out from the answers so far (the organisation's name from the owner's email domain,
   * where Admin asks for the real one on its Home). It answers the step on a terminal and in a script alike.
   * Undefined: nothing to work it out from, so the step is asked (or reported missing) like any other. */
  derive?(answers: Readonly<Record<string, string>>): string | undefined;
  /** The step in a newcomer's words: what an optional extra is FOR ("the optional extras?" question lists these,
   * deduped), or what a quiet default is ("kept the usual: …"). */
  plainName?: string;
  /** A secret foxden can make itself: Enter at the prompt answers with this, and the source says "generated" so the
   * end screen can show it once. Only ever on a terminal: a script still has to supply the value. */
  generate?: () => string;
  /** Ask twice and require a match: install.sh:134-139. */
  confirm?: boolean;
  /** Asked as a select of these rows rather than typed; `defaultValue` is the recommended row. */
  choices?: ReadonlyArray<Choice>;
  /** Phase 2: does this step apply to the selection? Absent = always. Present steps read the manifests:
   * `basicAuthPass` on a `generated`+`bcrypt` env row, `anthropicApiKey` on a matching `answerKey`. */
  appliesTo?(manifests: readonly Manifest[]): boolean;
  /** True when an earlier answer makes this question moot (the AI key when the mode is "off"): it is answered blank
   * without asking, on a terminal. A flag, env var or foxden.yaml still sets it. */
  skipWhen?(answers: Readonly<Record<string, string>>): boolean;
  /** An older spelling of this step that keeps working: its flag, `FOXDEN_*` variable and foxden.yaml key, and how
   * its value reads as this step's (`--fennec-people fennec` is `--people own`). Never the way new docs say it. */
  legacy?: { flag?: string; envVar?: string; configKey?: string; map?(value: string): string };
  /** What the operator needs IN HAND: one prerequisites row (UX plan §6 step 1). Absent = made up on the spot. */
  prerequisite?: string;
  /** Asked before the optional-extras question: the web address (its DNS is checked the moment it is known) and, with
   * Admin in the install, the owner's email. Every unresolved question up to and including the last such step is
   * asked first, in registry order. */
  asksFirst?: boolean;
  /** Once the earlier answers are known, this step asked in other words: what changes (optional, title, validate). Null
   * keeps it as it is. The sign-in method, when it is answered, makes the chosen way's credentials required. Read
   * again just before the step is asked, so an answer given a moment earlier counts. */
  retune?(answers: Readonly<Record<string, string>>, interactive: boolean): Partial<InitStep> | null;
  /** null = valid; a string = the message the operator sees. */
  validate(value: string): string | null;
  prompt(caps: Capabilities): Promise<PromptOutcome>;
  /** One grey line for the collapsed transcript (§8.3): secrets masked. */
  summarize(value: string): string;
}

export type Answers = Record<string, string>;
export type AnswerSource = "flag" | "env" | "env-file" | "config" | "installed" | "suite" | "default" | "prompt" | "generated";

const MASK = "••••••••";

function maskOrShow(step: { secret?: boolean; optional?: boolean }, value: string): string {
  if (value === "") return step.optional ? "(blank)" : "(empty)";
  return step.secret ? MASK : value;
}

// --- Prompt implementations (clack) ---------------------------------------
// `b` is the back sentinel on TEXT steps only: with echo off a password may legitimately BE `b`, and reading it
// as navigation ends with a wrong hash in .env.

async function promptText(step: InitStep): Promise<PromptOutcome> {
  for (;;) {
    // `--recommended`: the usual value is the answer, unasked, unless it would be refused.
    if (takingRecommended() && step.defaultValue !== undefined && step.validate(step.defaultValue) === null) {
      sayTaken(step.title, step.defaultValue);
      return step.defaultValue;
    }
    const label = step.defaultValue !== undefined ? `${step.title} [${step.defaultValue}]` : step.title;
    // The default shows in the field itself, so Enter is visibly "take the recommended one".
    const answer = await clackAsk.text({ message: label, ...(step.defaultValue ? { placeholder: `${step.defaultValue} (recommended, Enter to take it)` } : {}) });
    if (cancelled(answer)) return CANCEL;

    const raw = typeof answer === "string" ? answer : "";
    if (raw === "b") return BACK;

    const value = raw === "" && step.defaultValue !== undefined ? step.defaultValue : raw;
    const err = step.validate(value);
    if (err === null) return value;
    defaultStreams().err(`${err}\n`);
  }
}

/** A `choices` step: one select, the cursor on the default (`--recommended` takes it unasked). */
async function promptChoice(step: InitStep): Promise<PromptOutcome> {
  const options = step.choices!.map((c) => (c.value === step.defaultValue ? { ...c, recommended: true } : c));
  const answer = await clackAsk.select({ message: step.title, options });
  return cancelled(answer) ? CANCEL : answer;
}

async function promptSecret(step: InitStep): Promise<PromptOutcome> {
  for (;;) {
    const first = await clackAsk.password({ message: step.title });
    if (cancelled(first)) return CANCEL;
    const value = typeof first === "string" ? first : "";
    // Enter on a secret foxden can make: `resolveAnswers` makes it. Nothing to confirm.
    if (value === "" && step.generate) return "";

    const err = step.validate(value);
    if (err !== null) {
      defaultStreams().err(`${err}\n`);
      continue;
    }

    if (!step.confirm) return value;

    const second = await clackAsk.password({ message: "Confirm" });
    if (cancelled(second)) return CANCEL;
    if (typeof second === "string" && second === value) return value;
    defaultStreams().err("passwords didn't match; try again\n");
  }
}

// --- Validators: install.sh checks only `*.*` and `*@*` (L141-142); same shape plus the paste mistakes operators make.

export function validateDomain(value: string): string | null {
  if (value.trim() === "") return "a domain is required (e.g. meet.example.com)";
  if (/^https?:\/\//i.test(value)) return "give the bare domain, not a URL (e.g. meet.example.com)";
  if (/[\s/]/.test(value)) return "a domain has no spaces or slashes (e.g. meet.example.com)";
  if (!value.includes(".")) return `domain looks wrong: ${value} (expected something like meet.example.com)`;
  // Mistakes that pass install.sh's `*.*` and then fail 200 s later at the health gate, after every mutation.
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(value)) return `${value} is an IP address: Let's Encrypt only issues for a name; point a domain at the box and give that`;
  if (/:\d+$/.test(value)) return `give the domain without a port (${value.replace(/:\d+$/, "")}): the suite serves on 443`;
  if (value.endsWith(".")) return `drop the trailing dot: ${value.slice(0, -1)}`;
  return null;
}

export function validateEmail(value: string): string | null {
  if (value.trim() === "") return "an admin email is required (Let's Encrypt renewal + Arctic admin)";
  if (!/^[^\s@]+@[^\s@]+$/.test(value)) return `email looks wrong: ${value}`;
  // This address becomes the first admin, and its domain the home and sign-in domain. A free-mail one would let in
  // every account at the provider, so it is refused here, saying what it would have done in words.
  const domain = value.slice(value.lastIndexOf("@") + 1).trim().toLowerCase();
  if (isFreeMailDomain(domain)) {
    return (
      `${domain} is a free-mail domain: this address becomes the Owner, and anyone with an address at ${domain} ` +
      "would be allowed to sign in. " +
      "Give an address on your organisation's own domain, and invite anyone with a personal address afterwards"
    );
  }
  return null;
}

function required(label: string) {
  return (value: string): string | null => {
    if (value.trim() === "") return `${label} is required`;
    // A flag, env var or YAML block scalar can carry a line break, which would become extra `.env` lines.
    if (/[\r\n]/.test(value)) return `${label} must be one line`;
    return null;
  };
}

/** Blank is fine; a value is one line, as in `required`. */
function oneLine(label: string) {
  return (value: string): string | null => (/[\r\n]/.test(value) ? `${label} must be one line` : null);
}

/** One directory id or blank: Arctic's AUTH_MICROSOFT_TENANT takes exactly one, and Admin's allowlist starts from it. */
export function validateTenantId(value: string): string | null {
  if (value === "" || /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)) return null;
  return `a tenant id is one GUID (Entra admin centre → Overview → Tenant ID), got: ${value}`;
}

/** The ways in the sign-in question offers. `later` (and a blank answer) asks for no credential: Admin's setup link
 * signs the owner in, and the console is where a provider or mail is added. */
export const SIGN_IN_METHODS: readonly string[] = ["email", "google", "microsoft", "later"];

/** The two answers to "which web address": Codefox's free one, or the person's own domain. */
export const ADDRESS_CHOICES: readonly string[] = ["hosted", "own"];

/** Google or Microsoft was chosen: a way in that needs no mail. */
function isProviderSignIn(answers: Readonly<Record<string, string>>): boolean {
  return answers.signInMethod === "google" || answers.signInMethod === "microsoft";
}

const NO_DOMAIN_WORDS = /^(none|no|n\/a|na|nothing|no domain|i have no domain|i don't have one|dont have one)$/i;

/** The person has no domain to give. */
export function saysNoDomain(value: string): boolean {
  return NO_DOMAIN_WORDS.test(value.trim());
}

/** How to get a domain, the one way forward wherever Codefox gives out no free address. */
const OWN_DOMAIN_WAY =
  "Buy or point a domain: any registrar works. Create one A record at this server's address: the name you\n" +
  "     want, or *.your-domain for a suite (it covers every product). foxden init waits for it, then type the name here.";

/** What a person with no domain needs to hear, plainly: the way forward, and no other. The free address is not named:
 * it is offered only where Codefox is giving them out (`offerFreeAddress`, which swaps in `NO_DOMAIN_HELP_WITH_FREE`). */
export const NO_DOMAIN_HELP = `no domain yet? ${OWN_DOMAIN_WAY.replace("\n     ", "\n  ")}`;

/** The same, where the free address was offered: the two ways forward, and no third. */
export const NO_DOMAIN_HELP_WITH_FREE =
  "no domain yet? There are two ways forward:\n" +
  "  1. Take the free address from Codefox, <name>-xxxx.hosted.codefox.ai: type b to go back and choose it, or run\n" +
  "     `foxden init --address hosted`. Codefox is sent this server's IP, gives out eight a week, and the address\n" +
  "     cannot send mail. `foxden domain set` moves the install to your own domain later.\n" +
  `  2. ${OWN_DOMAIN_WAY}`;

/** `ops@acme.io` gives `acme.io`: what the products call the company until its real name is set on Admin's Home. */
export function orgNameFromEmail(answers: Readonly<Record<string, string>>): string | undefined {
  const email = (answers.adminEmail ?? "").trim();
  const domain = email.slice(email.lastIndexOf("@") + 1).toLowerCase();
  return email.includes("@") && domain !== "" ? domain : undefined;
}

function validateResendSender(value: string): string | null {
  return sendingDomain(value) === null ? "give a sender on your verified Resend domain, e.g. hello@example.com" : null;
}

function validateResendKey(value: string): string | null {
  return RESEND_KEY.test(value) ? null : "a Resend API key with sending access is required (starts with re_)";
}

/** Resend when the email link is how people sign in: both halves, as given. */
const RESEND_REQUIRED = {
  sender: {
    optional: false,
    title: "Sign-in email sender (on a domain already verified in Resend, e.g. hello@example.com)",
    validate: validateResendSender,
  },
  key: { optional: false, title: "Resend API key with sending access (hidden)", validate: validateResendKey },
} satisfies Record<string, Partial<InitStep>>;

/** Resend asked as an extra, when a provider is how people sign in: still useful for invitations and notifications. */
const RESEND_OPTIONAL = {
  sender: {
    optional: true,
    plainName: "email for invitations and notifications",
    title: "Email sender for invitations and notifications, optional (a domain verified in Resend, e.g. hello@example.com), blank = none",
    prerequisite: "a sender on a domain verified in Resend, for invitations and notifications (optional)",
    validate: (value: string): string | null => (value === "" ? null : validateResendSender(value)),
  },
  key: {
    optional: true,
    plainName: "email for invitations and notifications",
    title: "Resend API key with sending access, optional (hidden), blank = none",
    prerequisite: "a Resend API key, for invitations and notifications (optional)",
    validate: (value: string): string | null => (value === "" ? null : validateResendKey(value)),
  },
} satisfies Record<string, Partial<InitStep>>;

const GOOGLE_ID_TITLE = "Google OAuth client id (console.cloud.google.com, Credentials)";
const GOOGLE_SECRET_TITLE = "Google OAuth client secret";
const ENTRA_ID_TITLE = "Microsoft Entra app (client) id";
const ENTRA_SECRET_TITLE = "Microsoft Entra client secret";
const ENTRA_TENANT_TITLE = "Microsoft Entra directory (tenant) id";

function always(): string | null {
  return null;
}

// --- The registry: install.sh's prompt order (L121-139). No `appliesTo` = asked for every selection; registry
// credentials are deliberately always asked (one shared GHCR login pulls every product's images).

/** Any selected manifest has a prompted env row wired to this answer id (manifest `answerKey`). */
function anyAnswerKey(answerKey: string) {
  return (manifests: readonly Manifest[]): boolean =>
    manifests.some((m) => m.env.some((row) => row.kind === "prompted" && row.answerKey === answerKey));
}

/** Any selected manifest hashes a Basic-Auth password (generated bcrypt row): today Arctic's interim gate. */
function anyBcryptRow(manifests: readonly Manifest[]): boolean {
  return manifests.some((m) => m.env.some((row) => row.kind === "generated" && row.gen === "bcrypt"));
}

/** Arctic alone manages the backup passphrase file (T9b); other products' backup keys are `unmanaged`. */
function recallSelected(manifests: readonly Manifest[]): boolean {
  return manifests.some((m) => m.id === "recall");
}

/** Any selected manifest DECLARES this env key (`env` or `unmanaged`). Read off the manifests, not a product list:
 * as `recallSelected` the off-site backup question was Arctic-only while the hand-over screen printed the off-site
 * command for every installed product (audit 08-docs-parity H2). */
function anyDeclaresKey(key: string) {
  return (manifests: readonly Manifest[]): boolean =>
    manifests.some((m) => m.env.some((row) => row.key === key) || m.unmanaged.includes(key));
}

/** Codefox Admin is in this selection: its gateway runs every product's AI and is the one place a vendor key goes. */
function adminSelected(manifests: readonly Manifest[]): boolean {
  return manifests.some((m) => m.id === "management");
}

type Spelling = "flag" | "flagKind" | "configKey" | "envVar";

/** A step from its spec. Its three non-interactive spellings derive from the id (§4.2): `--kebab-id`, the id as the
 * foxden.yaml key, and `FOXDEN_SNAKE_ID`; a secret's flag names a FILE (§4.5), so it ends `-file`. */
function step(spec: Omit<InitStep, "prompt" | "summarize" | Spelling> & Partial<Pick<InitStep, "summarize" | Spelling>>): InitStep {
  const kebab = spec.id.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
  const built: InitStep = {
    flag: `--${kebab}${spec.secret ? "-file" : ""}`,
    flagKind: spec.secret ? "file" : "value",
    configKey: spec.id,
    envVar: `FOXDEN_${kebab.replace(/-/g, "_").toUpperCase()}`,
    ...spec,
    prompt: (_caps: Capabilities) => (spec.secret ? promptSecret(built) : spec.choices ? promptChoice(built) : promptText(built)),
    summarize: spec.summarize ?? ((value: string) => `${spec.title}: ${maskOrShow(spec, value)}`),
  };
  return built;
}

export const STEPS: readonly InitStep[] = [
  // Which web address: Codefox's free one, or the person's own domain. A
  // choice, not a value: `init` asks Codefox for the name once the answers are in (address.ts), and the domain question
  // below is then never asked. As the registry holds it, it is never asked: a script that says nothing keeps its own
  // domain, as before, and `--address hosted` is how it says otherwise. `offerFreeAddress` is what makes it a question,
  // on a terminal, wherever a free address can be given.
  step({
    id: "address",
    title: "Which web address should it have?",
    // Optional, with a default: nothing has to say it, so no example line and no checklist row asks for it.
    optional: true,
    defaultValue: "own",
    asksFirst: true,
    choices: [
      {
        value: "hosted",
        label: "A free address from Codefox",
        hint: "<name>-xxxx.hosted.codefox.ai, ready in about a minute; Codefox is sent this server's IP, gives out eight a week, and it cannot send mail",
      },
      { value: "own", label: "My own domain", hint: "you type it next and point its DNS at this server; foxden waits for the record" },
    ],
    skipWhen: () => true,
    validate: (value) => (value === "" || ADDRESS_CHOICES.includes(value) ? null : `answer hosted or own, got: ${value}`),
    summarize: (value) => `Web address: ${value === "hosted" ? "a free one from Codefox" : value === "own" ? "your own domain" : value}`,
  }),
  step({
    id: "domain",
    title: "Web address for it, e.g. meet.yourcompany.com (no domain yet? type none): its DNS must point at this server",
    prerequisite: "a web address: your own domain (its DNS A record will point at this box), or the free one where foxden offers it",
    asksFirst: true,
    skipWhen: (answers) => answers.address === "hosted",
    validate: (value) => (saysNoDomain(value) ? NO_DOMAIN_HELP : validateDomain(value)),
  }),
  step({
    id: "adminEmail",
    title: "Your email: you become the Owner, and it is the security-certificate contact",
    prerequisite: "an email address you can read: the Owner, and the certificate contact",
    validate: validateEmail,
  }),
  step({
    id: "orgName",
    title: "Organisation name (shown in the app and on outbound email)",
    appliesTo: anyAnswerKey("orgName"),
    validate: required("the organisation name"),
  }),
  // How people sign in is not needed to start (product owner): Admin's setup link signs the owner in
  // (manifest `setupLink`), and the console is where a provider or mail is added. So it is one of the extras, blank
  // unless asked for. Answered, it decides which credentials the steps after it need (`retune`): the email link makes
  // the Resend sender and key required, Google or Microsoft that provider's, and `later` none. Nothing a product boots
  // on needs Resend: its key is optional in every env schema (EMAIL_BACKEND=resend asks for it only once the key is set).
  step({
    id: "signInMethod",
    plainName: "how people sign in",
    title: "How will people sign in?",
    optional: true,
    choices: [
      { value: "email", label: "Email link", hint: "a sign-in link by mail; needs a Resend sender and API key" },
      { value: "google", label: "Google", hint: "your Google OAuth client id and secret; email is then optional" },
      { value: "microsoft", label: "Microsoft", hint: "a Microsoft Entra app: client id, secret and tenant id; email is then optional" },
      { value: "later", label: "Decide later, in Admin", hint: "the setup link signs you in; add sign-in for your people on the console" },
    ],
    appliesTo: (manifests) => manifests.some((m) => m.id === "management"),
    validate: (value) => (value === "" || SIGN_IN_METHODS.includes(value) ? null : `answer email, google, microsoft or later, got: ${value}`),
    summarize: (value) => `How people sign in: ${value === "" || value === "later" ? "decided later, in Admin" : value}`,
  }),
  step({
    id: "resendFromEmail",
    title: RESEND_REQUIRED.sender.title,
    plainName: "sign-in email",
    prerequisite: "a sender on a domain verified in Resend (resend.com/domains), for sign-in links by mail",
    appliesTo: anyAnswerKey("resendFromEmail"),
    validate: validateResendSender,
    retune: (a) => (isProviderSignIn(a) ? RESEND_OPTIONAL.sender : a.signInMethod === "email" ? RESEND_REQUIRED.sender : null),
  }),
  step({
    id: "resendApiKey",
    title: RESEND_REQUIRED.key.title,
    plainName: "sign-in email",
    prerequisite: "a Resend API key with sending access for that domain",
    secret: true,
    appliesTo: anyAnswerKey("resendApiKey"),
    validate: validateResendKey,
    retune: (a) => (isProviderSignIn(a) ? RESEND_OPTIONAL.key : a.signInMethod === "email" ? RESEND_REQUIRED.key : null),
  }),
  // Admin in the install: who invites people, sets their role and removes access, for every product that can hand
  // its people to Admin (`peopleKeyOf`). `pairingFor` writes Fennec's, `peopleFor` (suite-answers.ts) everyone else's.
  // Applies only when Admin and such a product go on together: a product alone keeps its own People page.
  // Not a question (product owner: Admin is the gate): with Admin in the install, Admin manages
  // people, and the answer is printed with the other usual settings. `--people own` still answers it, for a box
  // whose roles have not been checked against Admin's yet.
  step({
    id: "people",
    plainName: "people managed by",
    title: "Who manages people in the products?",
    defaultValue: "admin",
    quiet: true,
    choices: [
      { value: "admin", label: "Foxden Admin", hint: "invites people, sets what each can do, removes access, in every product that supports it" },
      { value: "own", label: "Each product", hint: "each product's own People page" },
    ],
    appliesTo: (manifests) =>
      manifests.some((m) => m.id === "management") && manifests.some((m) => m.id !== "management" && peopleKeyOf(m) !== null),
    validate: (value) => (value === "admin" || value === "own" ? null : `answer admin or own, got: ${value}`),
    legacy: { flag: "--fennec-people", envVar: "FOXDEN_FENNEC_PEOPLE", configKey: "fennecPeople", map: (v) => (v === "fennec" ? "own" : v) },
  }),
  // Google and Microsoft are each a complete way in for Admin and Arctic, so each is asked only where a selected
  // manifest wires it, and required only where a row it answers is (`stepsForSelection`). No manifest requires one:
  // Fennec's Google client also carries the Workspace integration's scopes (products/crm/.env.example), and Fennec
  // runs without it, with Gmail, Calendar and Google sign-in off until it is given.
  step({
    id: "googleClientId",
    plainName: "Google sign-in",
    title: "Google OAuth client id (Google sign-in and the Workspace integration)",
    appliesTo: anyAnswerKey("googleClientId"),
    prerequisite: "a Google OAuth client (id and secret): Google sign-in and the Workspace integration",
    validate: required("the Google OAuth client id"),
    retune: (a) => (a.signInMethod === "google" ? { optional: false, title: GOOGLE_ID_TITLE, validate: required("the Google OAuth client id") } : null),
  }),
  step({
    id: "googleClientSecret",
    plainName: "Google sign-in",
    title: "Google OAuth client secret",
    secret: true,
    appliesTo: anyAnswerKey("googleClientSecret"),
    validate: required("the Google OAuth client secret"),
    retune: (a) => (a.signInMethod === "google" ? { optional: false, title: GOOGLE_SECRET_TITLE, validate: required("the Google OAuth client secret") } : null),
  }),
  step({
    id: "entraClientId",
    plainName: "Microsoft 365 sign-in",
    title: "Microsoft Entra app (client) id (Microsoft 365 sign-in and directory): blank = none",
    optional: true,
    appliesTo: anyAnswerKey("entraClientId"),
    prerequisite: "a Microsoft Entra app registration (client id, secret, tenant id), if people use Microsoft 365 (optional)",
    validate: oneLine("the Entra client id"),
    retune: (a) => (a.signInMethod === "microsoft" ? { optional: false, title: ENTRA_ID_TITLE, validate: required("the Entra client id") } : null),
  }),
  step({
    id: "entraClientSecret",
    plainName: "Microsoft 365 sign-in",
    title: "Microsoft Entra client secret: blank = none",
    secret: true,
    optional: true,
    appliesTo: anyAnswerKey("entraClientSecret"),
    validate: oneLine("the Entra client secret"),
    retune: (a) => (a.signInMethod === "microsoft" ? { optional: false, title: ENTRA_SECRET_TITLE, validate: required("the Entra client secret") } : null),
  }),
  step({
    id: "entraTenantId",
    plainName: "Microsoft 365 sign-in",
    title: "Microsoft Entra directory (tenant) id: blank = none",
    optional: true,
    appliesTo: anyAnswerKey("entraTenantId"),
    validate: validateTenantId,
    retune: (a) =>
      a.signInMethod === "microsoft"
        ? { optional: false, title: ENTRA_TENANT_TITLE, validate: (v: string) => (v.trim() === "" ? "the Entra tenant id is required" : validateTenantId(v)) }
        : null,
  }),
  // AI, once for the suite, and only with Admin in the selection: every product's AI runs through Admin's gateway, so
  // the key, when one is given, is Admin's. Nothing here names a vendor: the provider is read from the key's shape
  // (`detectAiProvider`), and `aiFor` (suite-answers.ts) places it. The old `--anthropic-api-key-file` still works.
  step({
    id: "aiMode",
    plainName: "AI write-ups",
    title: "How does AI run?",
    optional: true,
    choices: [
      { value: "gateway", label: "Admin's gateway", hint: "every product reaches AI through Foxden Admin; add its key on the console later" },
      { value: "key", label: "A key you paste", hint: "any provider, read from the key's shape, held by Admin's gateway" },
      { value: "off", label: "Off", hint: "no AI; a key on the console's AI gateway page turns it on any time" },
    ],
    appliesTo: adminSelected,
    validate: (value) => (value === "" || value === "gateway" || value === "key" || value === "off" ? null : `answer gateway, key or off, got: ${value}`),
  }),
  step({
    id: "aiApiKey",
    plainName: "AI write-ups",
    title: "AI provider key for Admin's gateway, any provider (hidden; blank = none)",
    secret: true,
    optional: true,
    appliesTo: adminSelected,
    skipWhen: (answers) => answers.aiMode === "off",
    prerequisite: "an AI provider key, if you want AI (optional)",
    validate: (value) => {
      if (/[\r\n]/.test(value)) return "the AI key must be one line";
      if (value === "") return null;
      return detectAiProvider({ key: value }).ok
        ? null
        : "this key's provider cannot be told from its shape (give a key with its vendor's own prefix, or paste it on the console's AI gateway page after the install)";
    },
    legacy: { flag: "--anthropic-api-key-file", envVar: "FOXDEN_ANTHROPIC_API_KEY", configKey: "anthropicApiKey" },
  }),
  step({
    id: "registryUsername",
    title: "Registry username, only if your images are private (blank = pull without signing in)",
    optional: true,
    plainName: "registry login",
    validate: oneLine("the registry username"),
  }),
  step({
    id: "registryToken",
    title: "Registry pull token (blank = pull without signing in)",
    secret: true,
    optional: true,
    plainName: "registry login",
    validate: always,
  }),
  step({
    id: "basicAuthUser",
    title: "Basic-Auth username for the interim gate",
    defaultValue: "arctic",
    quiet: true,
    plainName: "gate username",
    appliesTo: anyAnswerKey("basicAuthUser"),
    validate: required("the Basic-Auth username"),
  }),
  step({
    id: "basicAuthPass",
    title: "Password for the sign-in gate: press Enter and foxden makes a strong one",
    secret: true,
    confirm: true,
    // 24 URL-safe characters: typeable, and 144 bits, far past anything a gate is brute-forced at.
    generate: () => randomBytes(18).toString("base64url"),
    appliesTo: anyBcryptRow,
    validate: required("the Basic-Auth password"),
  }),
  // --- T9 gap fix (b): backups, which install.sh never installs. The passphrase lives in the file this names;
  // `foxden init` generates it 0600 when the path does not exist.
  step({
    id: "backupPassphraseFile",
    title: "Arctic's backup passphrase file (encrypts its backups; blank = /etc/foxden/arctic-backup.pass)",
    defaultValue: "/etc/foxden/arctic-backup.pass",
    quiet: true,
    plainName: "backup key file",
    boxPath: true,
    appliesTo: recallSelected,
    validate: required("the backup passphrase file path"),
  }),
  step({
    id: "backupRcloneRemote",
    plainName: "off-site backups",
    title: "Off-site rclone remote for backups (blank = local only)",
    optional: true,
    // An rclone remote can be an INLINE connection string, a live credential: `secret: true` keeps it out of the
    // otherwise-cleartext resume state (audit 05.6), and makes its flag `--backup-rclone-remote-file` (BREAKING: was
    // `--backup-rclone-remote <value>`). The env var, `--env-file` and `config set` still take it directly.
    secret: true,
    appliesTo: anyDeclaresKey("BACKUP_RCLONE_REMOTE"),
    prerequisite: "an rclone remote for off-site backups (optional)",
    validate: always,
  }),
];

/** What changes about a step when Admin is in the install: the owner's email is asked before the extras question, the
 * organisation's name is not asked (Admin asks for it on its Home, and the products read it from Admin; until then
 * they show the email's domain), and Arctic's gate password is made, not typed, and shown once on the hand-over. A
 * script still supplies the gate password: nothing is generated off a terminal. */
const WITH_ADMIN: Readonly<Record<string, Partial<InitStep>>> = {
  adminEmail: { asksFirst: true },
  orgName: { quiet: true, plainName: "organisation name, until you set it in Admin:", derive: orgNameFromEmail },
  basicAuthPass: { quiet: true, plainName: "the sign-in gate's password" },
};

/** The registry narrowed to what a selection needs, in registry order. A step the manifests answer is optional
 * when every selected row it answers is. Admin, Arctic and Fennec can all skip Google, and Admin can skip mail. */
export function stepsForSelection(manifests: readonly Manifest[]): InitStep[] {
  const withAdmin = adminSelected(manifests);
  return STEPS.filter((s) => s.appliesTo?.(manifests) ?? true).map((s) => {
    const tuned = withAdmin && WITH_ADMIN[s.id] !== undefined ? rebuilt(s, WITH_ADMIN[s.id]!) : s;
    const rows = manifests.flatMap((m) => m.env.filter((r) => r.kind === "prompted" && r.answerKey === s.id));
    if (tuned.optional || rows.length === 0 || rows.some((r) => r.kind === "prompted" && !r.optional)) return tuned;
    return rebuilt(tuned, {
      title: `${s.title}: blank = none`,
      optional: true,
      ...(s.prerequisite !== undefined ? { prerequisite: `${s.prerequisite} (optional)` } : {}),
      validate: (value) => (value === "" ? null : s.validate(value)),
    });
  });
}

/** The address question as a terminal asks it where Codefox's free address can be given, and Codefox says it is giving
 * them out (`freeAddressGiven`, FL-51): the free one is the first row and the cursor starts on it. A domain already
 * given (a flag, a variable) answers it, so it is not asked then. Without this the question is never asked and the
 * domain question stands alone, as it always did: a dry run, `--offline`, a server that already has an address, an
 * Admin that gives out no names. The domain question's "no domain yet?" help names the free address only here. */
export function offerFreeAddress(steps: readonly InitStep[]): InitStep[] {
  return steps.map((s) => {
    if (s.id === "address") return rebuilt(s, { defaultValue: "hosted", skipWhen: (answers) => answers.domain !== undefined });
    if (s.id === "domain") return rebuilt(s, { validate: (value) => (saysNoDomain(value) ? NO_DOMAIN_HELP_WITH_FREE : s.validate(value)) });
    return s;
  });
}

/** Reruns preserve the installed email configuration, including an SSO-only installation. Secrets
 * are resolution inputs, never prompt defaults or unmasked summaries. */
export async function emailForInstall(manifests: readonly Manifest[], fs: FsPort): Promise<{
  steps: InitStep[];
  installedAnswers: Answers;
  /** Whether an Admin already on this box holds a way in (Google, Microsoft or mail), for `adminWayInIssue`. */
  installedWayIn: boolean;
}> {
  const steps = stepsForSelection(manifests);
  const admin = manifests.find((m) => m.id === "management");
  const path = admin ? `${admin.installDir}/.env` : null;
  if (!path || !(await fs.exists(path))) return { steps, installedAnswers: {}, installedWayIn: false };
  const values = readEnvValues(await fs.readFile(path));
  const held = (key: string): boolean => (values.get(key) ?? "").trim() !== "";
  const installedWayIn =
    (held("GOOGLE_CLIENT_ID") && held("GOOGLE_CLIENT_SECRET")) ||
    (held("ENTRA_CLIENT_ID") && held("ENTRA_CLIENT_SECRET")) ||
    (held("RESEND_API_KEY") && held("RESEND_FROM_EMAIL"));
  const installedAnswers: Answers = {};
  return {
    installedWayIn,
    steps: steps.map((s) => {
      const row = admin!.env.find((r) => r.kind === "prompted" && r.answerKey === s.id);
      if (!row || !["resendApiKey", "resendFromEmail"].includes(s.id)) return s;
      installedAnswers[s.id] = values.get(row.key) ?? "";
      return rebuilt(s, { optional: true, validate: (value) => value === "" ? null : s.validate(value) });
    }),
    installedAnswers,
  };
}

/**
 * Admin has no password, so an install with no way in leaves a console nobody can open. The setup link is a way in
 * (product owner): `init` makes its token and the hand-over prints the link, so an Admin whose manifest
 * declares one is never refused for having no Google client, no Entra app and no mail key. What is left is the guard
 * for an Admin with no setup link at all: refused before anything is written, naming the answers that would fix it.
 * Null when the selection has no Admin, or a way in is declared, given or already held.
 */
export function adminWayInIssue(manifests: readonly Manifest[], answers: Readonly<Answers>, installedWayIn: boolean): string | null {
  const admin = manifests.find((m) => m.id === "management");
  if (admin === undefined || admin.setupLink !== undefined || installedWayIn) return null;
  const has = (...ids: string[]): boolean => ids.every((id) => (answers[id] ?? "").trim() !== "");
  if (has("googleClientId", "googleClientSecret") || has("entraClientId", "entraClientSecret", "entraTenantId") || has("resendFromEmail", "resendApiKey")) {
    return null;
  }
  return (
    "foxden init: Admin would have no way to sign in. It has no password, so give it one of: a sender address and a " +
    "Resend key (--resend-from-email, --resend-api-key-file: sign-in links by mail), a Google OAuth client " +
    "(--google-client-id, --google-client-secret-file), or a Microsoft Entra app (--entra-client-id, " +
    "--entra-client-secret-file, --entra-tenant-id)."
  );
}

/** `s` with some fields changed: rebuilt, because the prompt and the summary read their own step. */
function rebuilt(s: InitStep, over: Partial<InitStep>): InitStep {
  const { prompt: _prompt, summarize: _summarize, ...spec } = s;
  return step({ ...spec, ...over });
}

/** `step` asked in other words. */
export const withTitle = (s: InitStep, title: string): InitStep => rebuilt(s, { title });

/** `step` with a default the operator can accept with Enter. */
export const withDefault = (s: InitStep, value: string): InitStep => rebuilt(s, { defaultValue: value });

export class InitConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InitConfigError";
  }
}

export const DEFAULT_CONFIG_PATH = "foxden.yaml";

/** A file another user can write is the C3 lever: refused, whatever it holds. */
function refuseWritable(path: string, mode: number): void {
  if ((mode & 0o022) === 0) return;
  const octal = (mode & 0o777).toString(8).padStart(3, "0");
  throw new InitConfigError(`foxden init: refusing to read ${path}; it is group- or world-writable (mode ${octal}). Fix it with \`chmod go-w ${path}\`.`);
}

/** Reads and validates a config file at an EXPLICIT path (`--config`); `{}` when absent. No implicit `foxden.yaml` from cwd.
 * `foxden init` runs as root ON THE BOX, so it refuses a config any non-owner can write (as sudo and ssh do): a writable
 * `foxden.yaml` is a root-RCE lever: `backupPassphraseFile` alone pins every backup to an attacker's key (C3). The owner
 * must be root or THIS process's user: `--host` installs from a laptop where nothing is root (SB1.8). */
export async function loadInitConfig(
  fs: FsPort,
  path: string = DEFAULT_CONFIG_PATH,
  steps: readonly InitStep[] = STEPS,
  ownUid: number = process.getuid?.() ?? -1,
): Promise<Record<string, string>> {
  if (!(await fs.exists(path))) return {};

  const stat = await fs.stat(path);
  if (stat.uid !== 0 && stat.uid !== ownUid) {
    throw new InitConfigError(
      `foxden init: refusing to read ${path}; it is owned by uid ${stat.uid}, not by root or by you. ` +
        `A config foxden reads must be its reader's own. Fix it with \`chown root:root ${path}\` on the box, or own it yourself.`,
    );
  }
  refuseWritable(path, stat.mode);

  let parsed: unknown;
  try {
    parsed = parseYaml(await fs.readFile(path));
  } catch (err) {
    throw new InitConfigError(`foxden init: ${path} is not valid YAML: ${(err as Error).message}`);
  }
  if (parsed === null || parsed === undefined) return {};
  if (typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new InitConfigError(`foxden init: ${path} must be a map of settings, e.g. \`domain: meet.example.com\``);
  }

  const known = new Map(steps.map((s) => [s.configKey, s]));
  for (const s of steps) if (s.legacy?.configKey !== undefined) known.set(s.legacy.configKey, s);
  const out: Record<string, string> = {};

  for (const [key, raw] of Object.entries(parsed as Record<string, unknown>)) {
    const match = known.get(key);
    if (!match) {
      throw new InitConfigError(
        `foxden init: ${path} sets unknown key "${key}". Known keys: ${[...known.keys()].join(", ")}.`,
      );
    }
    if (match.secret) {
      // §4.5: a config file is a checked-in, world-readable artifact.
      throw new InitConfigError(
        `foxden init: ${path} sets "${key}", which is a secret. ` +
          `Secrets are never read from a config file. Pass ${match.flag} <path> or set ${match.envVar} instead.`,
      );
    }
    if (typeof raw !== "string" && typeof raw !== "number" && typeof raw !== "boolean") {
      throw new InitConfigError(`foxden init: ${path} key "${key}" must be a string, got ${typeof raw}.`);
    }
    out[match.configKey] = match.legacy?.configKey === key && match.legacy.map ? match.legacy.map(String(raw)) : String(raw);
  }

  return out;
}

/** `FOXDEN_*` names an env file may carry that are not a step's, so one file can say products AND answers. Any other
 * `FOXDEN_*` is a typo and is refused; an unprefixed name is somebody else's and is ignored. */
export const ENV_FILE_EXTRA_KEYS: readonly string[] = ["FOXDEN_PRODUCTS", "FOXDEN_DISABLED_PRODUCTS", "FOXDEN_TLS_MODE"];

/** The text behind `--env-file <path|->`: `-` is stdin. Reads where the operator is, never on the box. */
export async function readEnvFileText(
  fs: FsPort,
  path: string,
  readStdin: () => Promise<string>,
): Promise<{ text: string; mode: number | null }> {
  if (path === "-") return { text: await readStdin(), mode: null };
  if (!(await fs.exists(path))) throw new InitConfigError(`foxden init: --env-file ${path}: no such file`);
  const stat = await fs.stat(path);
  return { text: await fs.readFile(path), mode: stat.mode };
}

/** Parses and vets an env file. Secrets ARE accepted: the `FOXDEN_<KEY>` variables §4.5 allows, written down, and
 * unlike foxden.yaml nobody's checked-in artifact. Refused: a file another user can write (the C3 lever), a
 * non-`KEY=value` line, and a `FOXDEN_*` name nothing reads (a misspelled `FOXDEN_DOMIAN` must not become a silent
 * missing answer). `warn` gets the one advisory: a secret in a file others can read. */
export function parseEnvFile(
  text: string,
  path: string,
  steps: readonly InitStep[] = STEPS,
  mode: number | null = null,
  warn: (line: string) => void = () => {},
): Record<string, string> {
  const label = path === "-" ? "--env-file - (stdin)" : `--env-file ${path}`;
  if (mode !== null) refuseWritable(path, mode);
  const dump = parseEnvDump(text);
  if (dump.problems.length > 0) {
    throw new InitConfigError(
      `foxden init: ${label} is not KEY=value text:\n` + dump.problems.map((p) => `  ${p}`).join("\n"),
    );
  }
  const known = new Set([...steps.flatMap((s) => [s.envVar, ...(s.legacy?.envVar ? [s.legacy.envVar] : [])]), ...ENV_FILE_EXTRA_KEYS]);
  const secretVars = new Set(steps.filter((s) => s.secret).flatMap((s) => [s.envVar, ...(s.legacy?.envVar ? [s.legacy.envVar] : [])]));
  const out: Record<string, string> = {};
  let carriesSecret = false;
  for (const { key, value } of dump.vars) {
    if (known.has(key)) {
      out[key] = value;
      if (secretVars.has(key)) carriesSecret = true;
      continue;
    }
    if (key.startsWith("FOXDEN_")) {
      const near = didYouMean(key, [...known]);
      throw new InitConfigError(
        `foxden init: ${label} sets ${key}, which nothing reads.` +
          (near ? ` Did you mean ${near}?` : "") +
          `\n  → the names it takes: ${[...known].join(", ")}`,
      );
    }
    if (known.has(`FOXDEN_${key}`)) {
      throw new InitConfigError(
        `foxden init: ${label} sets ${key}; the wizard reads it as FOXDEN_${key}. Rename it, or drop it.`,
      );
    }
    // Somebody else's variable (an `env` dump carries PATH, HOME, …).
  }
  if (carriesSecret && mode !== null && (mode & 0o044) !== 0) {
    warn(`foxden init: ${path} carries a secret and other users can read it; fix it with \`chmod 600 ${path}\`.`);
  }
  return out;
}

/** `readEnvFileText` + `parseEnvFile`, the way `init` calls them. */
export async function loadEnvFile(
  fs: FsPort,
  path: string,
  readStdin: () => Promise<string>,
  steps: readonly InitStep[] = STEPS,
  warn: (line: string) => void = () => {},
): Promise<Record<string, string>> {
  const { text, mode } = await readEnvFileText(fs, path, readStdin);
  return parseEnvFile(text, path, steps, mode, warn);
}

/** The environment `init` resolves against: the process's own over the env file, as over docker's `--env-file`. */
export function envWithFile(
  env: Record<string, string | undefined>,
  fileVars: Record<string, string> | undefined,
): Record<string, string | undefined> {
  return fileVars ? { ...fileVars, ...env } : env;
}

export interface ParsedStepFlags {
  /** stepId → the raw flag argument (a value, or a path for `file` flags). */
  values: Record<string, string>;
  errors: string[];
}

/** Pulls this registry's flags out of an argv slice; unknown args are the command layer's. */
export function parseStepFlags(args: readonly string[], steps: readonly InitStep[] = STEPS): ParsedStepFlags {
  const byFlag = new Map(steps.map((s) => [s.flag, s]));
  for (const s of steps) if (s.legacy?.flag !== undefined) byFlag.set(s.legacy.flag, s);
  const values: Record<string, string> = {};
  const errors: string[] = [];

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === undefined) continue;
    const eq = arg.indexOf("=");
    const name = arg.startsWith("--") && eq > 0 ? arg.slice(0, eq) : arg;
    const step = byFlag.get(name);
    if (!step) continue;

    const inline = arg.startsWith("--") && eq > 0 ? arg.slice(eq + 1) : undefined;
    const value = inline ?? args[++i];
    if (value === undefined) {
      errors.push(`foxden init: ${step.flag} needs ${step.flagKind === "file" ? "a file path" : "a value"}`);
      continue;
    }
    values[step.id] = step.legacy?.flag === name && step.legacy.map ? step.legacy.map(value) : value;
  }

  return { values, errors };
}

export interface ResolveInput {
  args: readonly string[];
  env: Record<string, string | undefined>;
  caps: Capabilities;
  fs: FsPort;
  steps?: readonly InitStep[];
  configPath?: string;
  /** `--env-file`, already read and vetted: the rung between the live environment and foxden.yaml. */
  envFile?: Record<string, string>;
  /** Where `envFile` came from, for the message when a value fails. */
  envFilePath?: string;
  /** The box's suite record (/etc/foxden/suite.env): a question it already answers is not asked. */
  suiteRecord?: Readonly<Record<string, string>>;
  /** Existing product email values win over suite defaults on a rerun. */
  installedAnswers?: Readonly<Answers>;
  /** Test seam: defaults to the step's own clack prompt. */
  prompt?: (step: InitStep, caps: Capabilities) => Promise<PromptOutcome>;
  /** After each interactively answered step, so the command layer prints the grey line and footer (§8.1/§8.3). */
  onAnswered?: (step: InitStep, value: string, answeredCount: number, promptTotal: number) => void;
  /** Every step answered on a terminal without asking (quiet defaults, a value foxden made, skipped extras), once,
   * so the caller can say it in one line. */
  onDefaulted?: (taken: ReadonlyArray<Taken>) => void;
  /** Test seam: "set up the optional extras now?", asked once; defaults to clack's confirm, No preselected. */
  askExtras?: (extras: readonly InitStep[]) => Promise<boolean | typeof CANCEL>;
  /** Called once when the person said yes to the extras, with the ids still unanswered: answers the caller already
   * holds for them (an AI key found in the shell, taken with the person's consent). Each is validated like a typed
   * one; an id not on the list, or a value its step refuses, is dropped and the step is asked. */
  onExtras?: (open: ReadonlySet<string>) => Promise<Record<string, string> | typeof CANCEL>;
  /** Interactive only: called once, right after the domain is known (typed, or given by a flag or variable), before the
   * long questions. "quit" ends the run there, with nothing applied. The DNS check and its wait (dns-gate.ts). `soFar`
   * is every answer given up to here, for the caller to keep (never a secret) so `--resume` starts at this check. */
  onDomain?: (domain: string, soFar: Readonly<Answers>) => Promise<"go" | "quit">;
}

/** One step answered without asking. `made`: foxden generated the value (a password), so it is never shown here. */
export interface Taken {
  step: InitStep;
  value: string;
  made?: boolean;
}

export interface ResolveOk {
  ok: true;
  answers: Answers;
  sources: Record<string, AnswerSource>;
}

export interface ResolveFail {
  ok: false;
  exitCode: number;
  message: string;
  /** The §4.2 report as data for a `--json` caller. Only on the "N required answers are missing" refusal. */
  missing?: Array<{ id: string; flag: string; envVar: string }>;
}

export type ResolveResult = ResolveOk | ResolveFail;

export async function readFlagFile(fs: FsPort, step: InitStep, path: string): Promise<string> {
  if (!(await fs.exists(path))) {
    throw new InitConfigError(`foxden init: ${step.flag} ${path}: no such file`);
  }
  // Every trailing newline, not one: a token ending in "\n" fails docker login opaquely, and a password hashes wrong.
  return (await fs.readFile(path)).replace(/(?:\r?\n)+$/, "");
}

/** The §4.2 report: every unresolved step at once with all three spellings, first-failure is nine round trips in CI. */
function missingReport(missing: readonly InitStep[]): string {
  const lines = missing.map((s) => {
    const flag = `${s.flag} ${s.flagKind === "file" ? "<path>" : "<value>"}`;
    const config = s.secret ? "(secret, not accepted in foxden.yaml)" : `foxden.yaml: ${s.configKey}`;
    return `  ${s.id}\n      ${flag}\n      ${s.envVar}=…\n      ${config}`;
  });
  return [
    `foxden init: --non-interactive, but ${missing.length} required answer${
      missing.length === 1 ? " is" : "s are"
    } missing:`,
    ...lines,
    "Supply each with its flag, its environment variable (in the shell, or one per line in a file",
    "passed as --env-file <path>, or piped to --env-file -), or (non-secrets) foxden.yaml, then re-run.",
  ].join("\n");
}

/** Resolves every step: flag → env → foxden.yaml → prompt (§4.6). Non-interactive never prompts, it reports EVERY
 * missing step and exits 2. Interactive prompts the unresolved in registry order; `b` on a text step goes back one
 * PROMPTED step. Nothing is applied in this phase, which is what makes back always safe (§8.3). */
/** The value of a step's older environment spelling, read the way its current one is. */
function legacyEnv(step: InitStep, env: Readonly<Record<string, string | undefined>> | undefined): string | undefined {
  const name = step.legacy?.envVar;
  const raw = name === undefined ? undefined : env?.[name];
  return raw === undefined || step.legacy?.map === undefined ? raw : step.legacy.map(raw);
}

/** What the suite record answers for a step, or undefined (a blank counts as no answer). A record written before
 * may hold its AI key as `AI_API_KEY`; it still answers the AI key question, which is Admin's. */
export function suiteAnswer(step: InitStep, record: Readonly<Record<string, string>> | undefined): string | undefined {
  const fact = STEP_SUITE_FACT[step.id];
  const v = fact === undefined ? undefined : record?.[fact]?.trim() || (step.id === "aiApiKey" ? record?.AI_API_KEY?.trim() : undefined);
  return v === undefined || v === "" ? undefined : v;
}

export async function resolveAnswers(input: ResolveInput): Promise<ResolveResult> {
  try {
    return await resolveSteps(input);
  } catch (err) {
    // A missing `--*-file` target or a refused foxden.yaml: the message is the whole refusal.
    if (err instanceof InitConfigError) return { ok: false, exitCode: 2, message: err.message };
    throw err;
  }
}

const CANCELLED: ResolveFail = { ok: false, exitCode: 130, message: "foxden init: cancelled; nothing has been applied." };
/** Stopped on purpose at the DNS gate (a clean exit, not a cancel): nothing has been applied. */
const STOPPED: ResolveFail = { ok: false, exitCode: 0, message: "foxden init: stopped before the other questions, nothing has been applied." };

async function resolveSteps(input: ResolveInput): Promise<ResolveResult> {
  const steps = input.steps ?? STEPS;
  const answers: Answers = {};
  const sources: Record<string, AnswerSource> = {};
  const set = (s: InitStep, value: string, source: AnswerSource) => {
    answers[s.id] = value;
    sources[s.id] = source;
  };

  const flags = parseStepFlags(input.args, steps);
  if (flags.errors.length > 0) return { ok: false, exitCode: 2, message: flags.errors.join("\n") };
  // Only with an explicit --config; no implicit `foxden.yaml` from cwd (C3).
  const config = input.configPath !== undefined ? await loadInitConfig(input.fs, input.configPath, steps) : {};

  const unresolved: InitStep[] = [];
  for (const step of steps) {
    const flagArg = flags.values[step.id];
    const rungs: Array<[AnswerSource, string | undefined, string]> = [
      ["env", input.env[step.envVar] ?? legacyEnv(step, input.env), step.envVar],
      ["env-file", input.envFile?.[step.envVar] ?? legacyEnv(step, input.envFile), `${step.envVar} (--env-file ${input.envFilePath ?? "-"})`],
      ["config", config[step.configKey], `${input.configPath ?? DEFAULT_CONFIG_PATH} (${step.configKey})`],
      ["installed", input.installedAnswers?.[step.id], `installed configuration (${step.id})`],
      ["suite", suiteAnswer(step, input.suiteRecord), `${SUITE_ENV_PATH} (${STEP_SUITE_FACT[step.id] ?? step.id})`],
    ];
    const hit: [AnswerSource, string | undefined, string] | undefined =
      flagArg !== undefined
        ? ["flag", step.flagKind === "file" ? await readFlagFile(input.fs, step, flagArg) : flagArg, step.flag]
        : rungs.find((r) => r[1] !== undefined);
    if (hit === undefined) {
      unresolved.push(step);
      continue;
    }
    const [source, value, from] = hit as [AnswerSource, string, string];
    const err = step.validate(value);
    if (err !== null) return { ok: false, exitCode: 2, message: `foxden init: ${from}: ${err}` };
    set(step, value, source);
  }

  if (unresolved.length === 0) return { ok: true, answers, sources };

  // A step asked in other words once the answers it depends on are known (the sign-in method).
  const retuned = (s: InitStep): InitStep => {
    const over = s.retune?.(answers, input.caps.interactive);
    return over ? rebuilt(s, over) : s;
  };
  const reshaped = (list: readonly InitStep[]): InitStep[] => list.map(retuned);
  /** What the answers so far make of a `derive` step, when it is a value the step accepts. */
  const derived = (s: InitStep): string | undefined => {
    const value = s.quiet === true ? s.derive?.(answers) : undefined;
    return value !== undefined && s.validate(value) === null ? value : undefined;
  };

  if (!input.caps.interactive) {
    // A script never sees the address question: its declared default (its own domain) stands.
    for (const s of unresolved) if (s.asksFirst && s.defaultValue !== undefined) set(s, s.defaultValue, "default");
    for (const s of unresolved) {
      if (answers[s.id] !== undefined) continue;
      // A question an answer already given makes moot (the domain, under `--address hosted`) is blank, as on a terminal.
      if (s.skipWhen?.(answers)) set(s, "", "default");
      else {
        const value = derived(s);
        if (value !== undefined) set(s, value, "default");
      }
    }
    const rest = reshaped(unresolved.filter((s) => answers[s.id] === undefined));
    // A declared default answers the step; an optional step without one is blank (as install.sh's ANTHROPIC_API_KEY).
    // A step worked out from another answer is not listed beside the answer it waits on: supplying that one settles
    // both, and a script told to pass `--org-name` as well would be told to do something it need not.
    const missing = rest.filter((s) => s.defaultValue === undefined && !s.optional && !(s.quiet === true && s.derive !== undefined));
    if (missing.length > 0) {
      return {
        ok: false,
        exitCode: 2,
        message: missingReport(missing),
        missing: missing.map((s) => ({ id: s.id, flag: s.flag, envVar: s.envVar })),
      };
    }
    for (const s of rest) set(s, s.defaultValue ?? "", "default");
    return { ok: true, answers, sources };
  }

  // A person gets the questions that need a person: a quiet default is taken, and every optional extra waits behind
  // one question, No preselected: Arctic alone runs on its own sign-in gate and needs none of them.
  const taken: Taken[] = [];
  const take = (s: InitStep, value: string) => {
    set(s, value, "default");
    taken.push({ step: s, value });
  };
  const quiet = (s: InitStep) => s.quiet === true && (s.defaultValue !== undefined || s.derive !== undefined || s.generate !== undefined);
  for (const s of unresolved) if (s.quiet === true && s.derive === undefined && s.defaultValue !== undefined) take(s, s.defaultValue);
  /** The quiet steps whose value is worked out or made: taken once the questions before them are answered. One that
   * cannot be worked out yet stays unanswered, and is asked. */
  const takeWorkedOut = (): void => {
    for (const s of unresolved) {
      if (answers[s.id] !== undefined || s.quiet !== true) continue;
      const value = derived(s);
      if (value !== undefined) take(s, value);
      else if (s.derive === undefined && s.defaultValue === undefined && s.generate !== undefined) {
        const made = s.generate();
        set(s, made, "generated");
        taken.push({ step: s, value: made, made: true });
      }
    }
  };

  const promptFn = input.prompt ?? ((s: InitStep, c: Capabilities) => s.prompt(c));
  // Once, the moment the domain is known: typed here, or already given by a flag or variable.
  let domainChecked = false;
  const checkDomain = async (): Promise<ResolveFail | null> => {
    if (domainChecked || input.onDomain === undefined || answers.domain === undefined) return null;
    domainChecked = true;
    return (await input.onDomain(answers.domain, answers)) === "quit" ? STOPPED : null;
  };

  /** Asks `list` in order. `b` goes back one prompted step; an answer a later one made moot is blank, unasked. */
  const runPrompts = async (list: readonly InitStep[], base: number, total: number): Promise<ResolveFail | null> => {
    const skipped = new Set<string>();
    let i = 0;
    while (i < list.length) {
      // Reshaped now, not when the list was drawn up: the sign-in method may have been answered a moment ago.
      const step = retuned(list[i]!);
      if (step.skipWhen?.(answers)) {
        skipped.add(step.id);
        set(step, "", "default");
        i += 1;
        continue;
      }
      const outcome = await promptFn(step, input.caps);
      if (outcome === CANCEL) return CANCELLED;
      if (outcome === BACK) {
        if (i === 0) {
          defaultStreams().err("this is the first question; nothing to go back to\n");
          continue;
        }
        do {
          i -= 1;
          delete answers[list[i]!.id];
          delete sources[list[i]!.id];
        } while (i > 0 && skipped.has(list[i]!.id));
        continue;
      }

      // Enter on a secret foxden can make; Enter on a step with a default takes it, whichever prompt asked.
      const made = outcome === "" && step.generate !== undefined;
      const value = made ? step.generate!() : outcome === "" && step.defaultValue !== undefined ? step.defaultValue : outcome;
      const err = step.validate(value);
      if (err !== null) {
        // A custom prompt seam may skip the in-prompt validation loop.
        defaultStreams().err(`${err}\n`);
        continue;
      }
      set(step, value, made ? "generated" : "prompt");
      i += 1;
      // A question an earlier answer made moot is not a step the person took, or has left: neither one already
      // passed over, nor one this answer has just settled (the domain, once the free address is taken).
      const moot = list.slice(i).filter((s) => s.skipWhen?.(answers) === true).length;
      input.onAnswered?.(step, value, base + i - skipped.size, total - skipped.size - moot);
      if (step.id === "domain") {
        const stopped = await checkDomain();
        if (stopped !== null) return stopped;
      }
    }
    return null;
  };

  const stoppedEarly = await checkDomain();
  if (stoppedEarly !== null) return stoppedEarly;

  // Every question up to and including the last one marked to come first (the web address, the owner's email) is asked
  // before the extras question.
  const lastLead = unresolved.reduce((at, s, i) => (s.asksFirst ? i : at), -1);
  const head = lastLead < 0 ? [] : unresolved.slice(0, lastLead + 1).filter((s) => !quiet(s) && (s.asksFirst || !s.optional));
  // "Step 1 of N" counts what will be asked whatever the extras answer is: these, and what is required after them.
  const leading = new Set(head.map((s) => s.id));
  const requiredAfter = unresolved.filter((s) => !quiet(s) && !leading.has(s.id) && !s.optional).length;
  const headFail = await runPrompts(head, 0, head.length + requiredAfter);
  if (headFail !== null) return headFail;
  takeWorkedOut();

  // The rest, as the answers so far shape it: what is optional waits behind the one extras question. Each step is
  // reshaped again when it is asked (`runPrompts`), since the sign-in method is itself one of the extras.
  const rest = unresolved.filter((s) => answers[s.id] === undefined);
  const extras = reshaped(rest).filter((s) => s.optional);
  const isExtra = new Set(extras.map((s) => s.id));
  let wantsExtras = false;
  if (extras.length > 0) {
    const asked = await (input.askExtras ?? askExtras)(extras);
    if (asked === CANCEL) return CANCELLED;
    wantsExtras = asked;
    if (!wantsExtras) for (const s of extras) take(s, "");
    else if (input.onExtras) {
      const given = await input.onExtras(new Set(rest.map((s) => s.id)));
      if (given === CANCEL) return CANCELLED;
      for (const s of rest) {
        const value = given[s.id];
        if (value !== undefined && s.validate(value) === null) set(s, value, "env");
      }
    }
  }
  if (taken.length > 0) input.onDefaulted?.(taken);
  const prompted = rest.filter((s) => answers[s.id] === undefined && (wantsExtras || !isExtra.has(s.id)));
  const tailFail = await runPrompts(prompted, head.length, head.length + prompted.length);
  if (tailFail !== null) return tailFail;

  return { ok: true, answers, sources };
}

/** A short name for an optional step, for the one "extras" question: what it is for, else its title up to the first aside. */
function shortTitle(s: InitStep): string {
  return s.plainName ?? s.title.split(/ \(|: /)[0]!.trim();
}

/** What a step asks, in the question's own words, for the wizard's "step 3 of 4" bar: "Your email", never `adminEmail`. */
export function questionLabel(s: InitStep): string {
  return s.plainName ?? s.title.split(/ \(|: |, e\.g\./)[0]!.trim();
}

/** The one line for everything taken without asking: the quiet defaults by name, what foxden made (never its value),
 * the extras as left for later. */
export function defaultedLine(taken: ReadonlyArray<Taken>): string {
  // The registry login's user is half of a credential: a re-run that found it on the box names where, not who.
  const masked = (t: Taken) => t.step.secret || t.step.id === "registryUsername";
  const kept = taken.filter((t) => t.value !== "" && !t.made).map((t) => `${shortTitle(t.step)} ${masked(t) ? "••••••••" : t.value}`);
  const made = taken.filter((t) => t.made).map((t) => shortTitle(t.step));
  const later = taken.some((t) => t.value === "");
  return [
    kept.length > 0 ? `kept the usual: ${kept.join(", ")}` : "",
    made.length > 0 ? `made for you, shown once at the end: ${made.join(", ")}` : "",
    later ? "extras left for later" : "",
  ]
    .filter(Boolean)
    .join(" · ");
}

/** The one question that stands for every optional extra. With Admin in the install the console is where they are
 * added later, and the CLI is the equal other way. */
export function extrasQuestion(extras: readonly InitStep[], withAdmin = false): string {
  const names = [...new Set(extras.map(shortTitle))];
  const listed = names.length === 1 ? names[0]! : `${names.slice(0, -1).join(", ")} or ${names.at(-1)!}`;
  const later = withAdmin ? "Admin's console or `foxden config set` adds them any time" : "`foxden config set` adds them any time";
  return `Add ${listed} now? Not needed to start: ${later}`;
}

async function askExtras(extras: readonly InitStep[]): Promise<boolean | typeof CANCEL> {
  const answer = await clackAsk.confirm({ message: extrasQuestion(extras), initialValue: false });
  if (cancelled(answer)) return CANCEL;
  return answer === true;
}
