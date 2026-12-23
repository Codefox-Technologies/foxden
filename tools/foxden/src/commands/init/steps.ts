/** The answers `foxden install` takes, and the one way each is resolved (plan T7; PRD §4.2, §4.5, §4.6, §7).
 * §4.2: each step declares its flag, `FOXDEN_*` variable and `foxden.yaml` key, so a script can say everything.
 * §4.5: a secret's flag is `--<key>-file`, never `--<key> <value>` (argv lands in shell history and `ps`). Secrets come
 *   from a file or `FOXDEN_<KEY>`; foxden.yaml refuses them.
 * §4.6 resolution: flag → env → `--env-file` → foxden.yaml → what the server already holds. The live environment wins
 *   over the file, as over a docker `.env`. A value failing `validate` errors with the fix.
 * A person is asked two of these, the domain and their email (ask.ts), and only when nothing answered them. The rest is
 * worked out, made, or left blank: with Admin on the server, sign-in, mail, Google, Microsoft, AI and off-site backups
 * are forms there (product owner), and every one of them is still a flag here. */

import { RESEND_KEY, sendingDomain } from "../email.ts";
import { domainOf, isFreeMailDomain } from "@codefox/shared/tenancy/domains.ts";
import { readEnvValues } from "../../env/parse.ts";
import { randomBytes } from "node:crypto";
import type { Manifest } from "../../manifest/schema.ts";
import { parse as parseYaml } from "yaml";
import { parseEnvDump } from "../../env/dump.ts";
import type { FsPort } from "../../ports/fs.ts";
import { didYouMean } from "../../term/usage.ts";
import { STEP_SUITE_FACT, SUITE_ENV_PATH } from "../../suite-record.ts";
import { detectAiProvider } from "@codefox/shared/ai/providers.ts";
import { peopleKeyOf } from "./suite-answers.ts";

type FlagKind = "value" | "file";

export interface InitStep {
  /** Also the answers key and the foxden.yaml key. */
  id: string;
  /** What it is, in a few plain words: `foxden install --answers` prints it. */
  title: string;
  /** §4.2: secret steps name a FILE flag (§4.5), the value never appears in argv. */
  flag: string;
  flagKind: FlagKind;
  configKey: string;
  envVar: string;
  secret?: boolean;
  /** Blank is an acceptable final answer. */
  optional?: boolean;
  /** The answer NAMES A FILE ON THE BOX, not a value and not a file to read
   * here. Over `--host` the two machines have different filesystems, and an
   * operator answering with a path on their own Mac had it written verbatim
   * into the box's `.env` (and the file created on the box under `/Users/…`).
   * `resolveBoxPathAnswers` (box-path.ts) settles which side a path means
   * before the plan is built; `defaultValue` is the box path it copies to. */
  boxPath?: boolean;
  defaultValue?: string;
  /** Worked out from the answers so far when nobody gave it: the organisation's name from its domain, until it is set in
   * Admin. Undefined: nothing to work it out from. */
  derive?(answers: Readonly<Record<string, string>>): string | undefined;
  /** A secret foxden can make itself, for a person: the end screen shows it once. A script still supplies it, since
   * what it prints is a log. */
  generate?: () => string;
  /** Phase 2: does this step apply to the selection? Absent = always. Present steps read the manifests:
   * `basicAuthPass` on a `generated`+`bcrypt` env row. */
  appliesTo?(manifests: readonly Manifest[]): boolean;
  /** True when an earlier answer makes this one moot (the AI key when the mode is "off"): it is blank. */
  skipWhen?(answers: Readonly<Record<string, string>>): boolean;
  /** An older spelling of this step that keeps working: its flag, `FOXDEN_*` variable and foxden.yaml key, and how
   * its value reads as this step's (`--fennec-people fennec` is `--people own`). Never the way new docs say it. */
  legacy?: { flag?: string; envVar?: string; configKey?: string; map?(value: string): string };
  /** What changes once the earlier answers are known: the sign-in method makes the chosen way's credentials required.
   * Null keeps the step as it is. */
  retune?(answers: Readonly<Record<string, string>>): Partial<InitStep> | null;
  /** null = valid; a string = the message the operator sees. */
  validate(value: string): string | null;
}

export type Answers = Record<string, string>;
/** `installed`: the server holds it already, an earlier install's or a stopped run's. */
export type AnswerSource = "flag" | "env" | "env-file" | "config" | "installed" | "suite" | "default" | "prompt" | "generated";

// --- Validators: install.sh checks only `*.*` and `*@*` (L141-142); same shape plus the paste mistakes operators make.

export function validateDomain(value: string): string | null {
  if (value.trim() === "") return "a domain is required (e.g. meet.example.com)";
  if (/^https?:\/\//i.test(value)) return "give the bare domain, not a URL (e.g. meet.example.com)";
  if (/[\s/]/.test(value)) return "a domain has no spaces or slashes (e.g. meet.example.com)";
  if (!value.includes(".")) return `domain looks wrong: ${value} (expected something like meet.example.com)`;
  // Mistakes that pass install.sh's `*.*` and then fail 200 s later at the health gate, after every mutation.
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(value)) return `${value} is an IP address: Let's Encrypt only issues for a name; point a domain at the server and give that`;
  if (/:\d+$/.test(value)) return `give the domain without a port (${value.replace(/:\d+$/, "")}): the suite serves on 443`;
  if (value.endsWith(".")) return `drop the trailing dot: ${value.slice(0, -1)}`;
  return null;
}

export function validateEmail(value: string): string | null {
  if (value.trim() === "") return "the owner's email address is required: they sign in with it, and certificates are asked for in its name";
  return /^[^\s@]+@[^\s@]+$/.test(value) ? null : `email looks wrong: ${value}`;
}

/** Why a personal address (gmail.com) cannot own what is being installed, or null when it can. Admin lets its owner in by
 * name. An app without Admin lets in by the domain of the owner's address, and anybody can have one at gmail.com. */
export function personalOwnerIssue(manifests: readonly Manifest[], email: string): string | null {
  const at = domainOf(email);
  if (!isFreeMailDomain(at) || adminSelected(manifests)) return null;
  return `anybody can have an address at ${at}, and an app installed without Admin lets in everybody at its owner's domain; give one at your company's own domain`;
}

/** The company's domain, as far as the answers tell: the one the owner's address is at. A personal address names no
 * company, so then it is the domain the apps go on. The company's records are filed under it and everybody at it can be
 * let in, so it is never one where anybody can have an address. */
export function companyDomain(answers: Readonly<Record<string, string>>): string | undefined {
  const own = domainOf(answers.adminEmail ?? "");
  return (isFreeMailDomain(own) ? answers.domain : own) || undefined;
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

/** The ways in the sign-in answer names. `later` (and a blank answer) asks for no credential: Admin's setup link
 * signs the owner in, and the console is where a provider or mail is added. */
const SIGN_IN_METHODS: readonly string[] = ["email", "google", "microsoft", "later"];

/** The two answers to "which web address": Codefox's free one, or the person's own domain. */
const ADDRESS_CHOICES: readonly string[] = ["hosted", "own"];

/** Google or Microsoft was chosen: a way in that needs no mail. */
function isProviderSignIn(answers: Readonly<Record<string, string>>): boolean {
  return answers.signInMethod === "google" || answers.signInMethod === "microsoft";
}

const NO_DOMAIN_WORDS = /^(none|no|n\/a|na|nothing|no domain|i have no domain|i don't have one|dont have one)$/i;

/** The person has no domain to give. */
export function saysNoDomain(value: string): boolean {
  return NO_DOMAIN_WORDS.test(value.trim());
}

/** What a person with no domain needs to hear where Codefox gives out no free address. */
export const NO_DOMAIN_HELP = "Foxden needs a domain. Any seller works (Cloudflare, Namecheap, your provider), for about 10 a year. Run foxden install again once you have it.";

function validateResendSender(value: string): string | null {
  return sendingDomain(value) === null ? "give a sender on your verified Resend domain, e.g. hello@example.com" : null;
}

function validateResendKey(value: string): string | null {
  return RESEND_KEY.test(value) ? null : "a Resend API key with sending access is required (starts with re_)";
}

/** Resend when the email link is how people sign in: both halves, as given. */
const RESEND_REQUIRED = {
  sender: { optional: false, validate: validateResendSender },
  key: { optional: false, validate: validateResendKey },
} satisfies Record<string, Partial<InitStep>>;

/** Resend beside a provider people sign in with: still useful for invitations and notifications. */
const RESEND_OPTIONAL = {
  sender: { optional: true, validate: (value: string): string | null => (value === "" ? null : validateResendSender(value)) },
  key: { optional: true, validate: (value: string): string | null => (value === "" ? null : validateResendKey(value)) },
} satisfies Record<string, Partial<InitStep>>;

function always(): string | null {
  return null;
}

// --- The registry, in install.sh's order (L121-139). No `appliesTo` = every selection.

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

/** A step from its spec. Its three spellings derive from the id (§4.2): `--kebab-id`, the id as the foxden.yaml key,
 * and `FOXDEN_SNAKE_ID`; a secret's flag names a FILE (§4.5), so it ends `-file`. */
function step(spec: Omit<InitStep, Spelling> & Partial<Pick<InitStep, Spelling>>): InitStep {
  const kebab = spec.id.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
  return {
    flag: `--${kebab}${spec.secret ? "-file" : ""}`,
    flagKind: spec.secret ? "file" : "value",
    configKey: spec.id,
    envVar: `FOXDEN_${kebab.replace(/-/g, "_").toUpperCase()}`,
    ...spec,
  };
}

export const STEPS: readonly InitStep[] = [
  // Which web address: Codefox's free one, or a domain of the person's own. A script that says nothing keeps its own
  // domain; `--address hosted` is how it says otherwise, and `init` asks Codefox for the name once the email is known
  // (address.ts).
  step({
    id: "address",
    title: "A free address from Codefox (hosted), or your own domain (own)",
    optional: true,
    defaultValue: "own",
    validate: (value) => (value === "" || ADDRESS_CHOICES.includes(value) ? null : `answer hosted or own, got: ${value}`),
  }),
  step({
    id: "domain",
    title: "Your domain: each app gets an address under it. Its DNS must point at the server",
    skipWhen: (answers) => answers.address === "hosted",
    validate: (value) => (saysNoDomain(value) ? NO_DOMAIN_HELP : validateDomain(value)),
  }),
  step({
    id: "adminEmail",
    title: "The owner's email address, and the contact for certificates",
    validate: validateEmail,
  }),
  step({
    id: "orgName",
    title: "The company's name, as people see it; its domain until it is set",
    appliesTo: anyAnswerKey("orgName"),
    derive: companyDomain,
    validate: required("the organisation name"),
  }),
  // How people sign in is not needed to start (product owner): Admin's setup link signs the owner in
  // (manifest `setupLink`), and the console is where a provider or mail is added. Answered, it decides which
  // credentials the steps after it need (`retune`): the email link makes the Resend sender and key required, Google or
  // Microsoft that provider's, and `later` none. Nothing a product boots on needs Resend: its key is optional in every
  // env schema (EMAIL_BACKEND=resend asks for it only once the key is set).
  step({
    id: "signInMethod",
    title: "How people sign in: email, google, microsoft, or later (in Admin)",
    optional: true,
    appliesTo: adminSelected,
    validate: (value) => (value === "" || SIGN_IN_METHODS.includes(value) ? null : `answer email, google, microsoft or later, got: ${value}`),
  }),
  step({
    id: "resendFromEmail",
    title: "The address email is sent from, on a domain verified in Resend",
    appliesTo: anyAnswerKey("resendFromEmail"),
    validate: validateResendSender,
    retune: (a) => (isProviderSignIn(a) ? RESEND_OPTIONAL.sender : a.signInMethod === "email" ? RESEND_REQUIRED.sender : null),
  }),
  step({
    id: "resendApiKey",
    title: "A Resend API key with sending access",
    secret: true,
    appliesTo: anyAnswerKey("resendApiKey"),
    validate: validateResendKey,
    retune: (a) => (isProviderSignIn(a) ? RESEND_OPTIONAL.key : a.signInMethod === "email" ? RESEND_REQUIRED.key : null),
  }),
  // Admin in the install: who invites people, sets their role and removes access, for every product that can hand
  // its people to Admin (`peopleKeyOf`). `pairingFor` writes Fennec's, `peopleFor` (suite-answers.ts) everyone else's.
  // Applies only when Admin and such a product go on together: a product alone keeps its own People page.
  // With Admin in the install, Admin manages people (product owner: Admin is the gate). `--people own`
  // still answers it, for a box whose roles have not been checked against Admin's yet.
  step({
    id: "people",
    title: "Who manages people: Admin for every app (admin), or each app (own)",
    defaultValue: "admin",
    appliesTo: (manifests) =>
      manifests.some((m) => m.id === "management") && manifests.some((m) => m.id !== "management" && peopleKeyOf(m) !== null),
    validate: (value) => (value === "admin" || value === "own" ? null : `answer admin or own, got: ${value}`),
    legacy: { flag: "--fennec-people", envVar: "FOXDEN_FENNEC_PEOPLE", configKey: "fennecPeople", map: (v) => (v === "fennec" ? "own" : v) },
  }),
  // Google and Microsoft are each a complete way in for Admin and Arctic, so each applies only where a selected
  // manifest wires it, and is required only where a row it answers is (`stepsForSelection`). No manifest requires one:
  // Fennec's Google client also carries the Workspace integration's scopes (products/crm/.env.example), and Fennec
  // runs without it, with Gmail, Calendar and Google sign-in off until it is given.
  step({
    id: "googleClientId",
    title: "A Google OAuth client's ID, for Google sign-in, mail and calendars",
    appliesTo: anyAnswerKey("googleClientId"),
    validate: required("the Google OAuth client id"),
    retune: (a) => (a.signInMethod === "google" ? { optional: false, validate: required("the Google OAuth client id") } : null),
  }),
  step({
    id: "googleClientSecret",
    title: "The same Google OAuth client's secret",
    secret: true,
    appliesTo: anyAnswerKey("googleClientSecret"),
    validate: required("the Google OAuth client secret"),
    retune: (a) => (a.signInMethod === "google" ? { optional: false, validate: required("the Google OAuth client secret") } : null),
  }),
  step({
    id: "entraClientId",
    title: "A Microsoft Entra app's (client) ID, for Microsoft 365 sign-in, mail and calendars",
    optional: true,
    appliesTo: anyAnswerKey("entraClientId"),
    validate: oneLine("the Entra client id"),
    retune: (a) => (a.signInMethod === "microsoft" ? { optional: false, validate: required("the Entra client id") } : null),
  }),
  step({
    id: "entraClientSecret",
    title: "The same Entra app's client secret",
    secret: true,
    optional: true,
    appliesTo: anyAnswerKey("entraClientSecret"),
    validate: oneLine("the Entra client secret"),
    retune: (a) => (a.signInMethod === "microsoft" ? { optional: false, validate: required("the Entra client secret") } : null),
  }),
  step({
    id: "entraTenantId",
    title: "The Microsoft 365 directory (tenant) ID",
    optional: true,
    appliesTo: anyAnswerKey("entraTenantId"),
    validate: validateTenantId,
    retune: (a) =>
      a.signInMethod === "microsoft"
        ? { optional: false, validate: (v: string) => (v.trim() === "" ? "the Entra tenant id is required" : validateTenantId(v)) }
        : null,
  }),
  // AI, once for the suite, and only with Admin in the selection: every product's AI runs through Admin's gateway, so
  // the key, when one is given, is Admin's. Nothing here names a vendor: the provider is read from the key's shape
  // (`detectAiProvider`), and `aiFor` (suite-answers.ts) places it. The old `--anthropic-api-key-file` still works.
  step({
    id: "aiMode",
    title: "How AI runs: through Admin (gateway), with a key given now (key), or off",
    optional: true,
    appliesTo: adminSelected,
    validate: (value) => (value === "" || value === "gateway" || value === "key" || value === "off" ? null : `answer gateway, key or off, got: ${value}`),
  }),
  step({
    id: "aiApiKey",
    title: "An API key from any AI provider, held by Admin",
    secret: true,
    optional: true,
    appliesTo: adminSelected,
    skipWhen: (answers) => answers.aiMode === "off",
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
    title: "A registry username, only where the apps' images are private",
    optional: true,
    validate: oneLine("the registry username"),
  }),
  step({
    id: "registryToken",
    title: "That registry's pull token",
    secret: true,
    optional: true,
    validate: always,
  }),
  step({
    id: "basicAuthUser",
    title: "The username at Arctic's own gate",
    defaultValue: "arctic",
    appliesTo: anyAnswerKey("basicAuthUser"),
    validate: required("the Basic-Auth username"),
  }),
  step({
    id: "basicAuthPass",
    title: "The password at Arctic's own gate",
    secret: true,
    // 24 URL-safe characters: typeable, and 144 bits, far past anything a gate is brute-forced at.
    generate: () => randomBytes(18).toString("base64url"),
    appliesTo: anyBcryptRow,
    validate: required("the Basic-Auth password"),
  }),
  // --- T9 gap fix (b): backups, which install.sh never installs. The passphrase lives in the file this names;
  // `foxden install` generates it 0600 when the path does not exist.
  step({
    id: "backupPassphraseFile",
    title: "The file Arctic's backups are encrypted with",
    defaultValue: "/etc/foxden/arctic-backup.pass",
    boxPath: true,
    appliesTo: recallSelected,
    validate: required("the backup passphrase file path"),
  }),
  step({
    id: "backupRcloneRemote",
    title: "Where a copy of every backup goes, as an rclone remote",
    optional: true,
    // An rclone remote can be an INLINE connection string, a live credential: `secret: true` keeps it out of the
    // otherwise-cleartext resume state (audit 05.6), and makes its flag `--backup-rclone-remote-file` (BREAKING: was
    // `--backup-rclone-remote <value>`). The env var, `--env-file` and `config set` still take it directly.
    secret: true,
    appliesTo: anyDeclaresKey("BACKUP_RCLONE_REMOTE"),
    validate: always,
  }),
];

/** The registry narrowed to what a selection needs, in registry order. A step the manifests answer is optional
 * when every selected row it answers is. Admin, Arctic and Fennec can all skip Google, and Admin can skip mail. */
export function stepsForSelection(manifests: readonly Manifest[]): InitStep[] {
  return STEPS.filter((s) => s.appliesTo?.(manifests) ?? true).map((s) => {
    const rows = manifests.flatMap((m) => m.env.filter((r) => r.kind === "prompted" && r.answerKey === s.id));
    if (s.optional || rows.length === 0 || rows.some((r) => r.kind === "prompted" && !r.optional)) return s;
    return { ...s, optional: true, validate: (value) => (value === "" ? null : s.validate(value)) };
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
      return { ...s, optional: true, validate: (value: string) => value === "" ? null : s.validate(value) };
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
    "foxden install: Admin would have no way to sign in. It has no password, so give it one of: a sender address and a " +
    "Resend key (--resend-from-email, --resend-api-key-file: sign-in links by mail), a Google OAuth client " +
    "(--google-client-id, --google-client-secret-file), or a Microsoft Entra app (--entra-client-id, " +
    "--entra-client-secret-file, --entra-tenant-id)."
  );
}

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
  throw new InitConfigError(`foxden install: refusing to read ${path}; it is group- or world-writable (mode ${octal}). Fix it with \`chmod go-w ${path}\`.`);
}

/** Reads and validates a config file at an EXPLICIT path (`--config`); `{}` when absent. No implicit `foxden.yaml` from cwd.
 * `foxden install` runs as root ON THE BOX, so it refuses a config any non-owner can write (as sudo and ssh do): a writable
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
      `foxden install: refusing to read ${path}; it is owned by uid ${stat.uid}, not by root or by you. ` +
        `A config foxden reads must be its reader's own. Fix it with \`chown root:root ${path}\` on the server, or own it yourself.`,
    );
  }
  refuseWritable(path, stat.mode);

  let parsed: unknown;
  try {
    parsed = parseYaml(await fs.readFile(path));
  } catch (err) {
    throw new InitConfigError(`foxden install: ${path} is not valid YAML: ${(err as Error).message}`);
  }
  if (parsed === null || parsed === undefined) return {};
  if (typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new InitConfigError(`foxden install: ${path} must be a map of settings, e.g. \`domain: meet.example.com\``);
  }

  const known = new Map(steps.map((s) => [s.configKey, s]));
  for (const s of steps) if (s.legacy?.configKey !== undefined) known.set(s.legacy.configKey, s);
  const out: Record<string, string> = {};

  for (const [key, raw] of Object.entries(parsed as Record<string, unknown>)) {
    const match = known.get(key);
    if (!match) {
      throw new InitConfigError(
        `foxden install: ${path} sets unknown key "${key}". Known keys: ${[...known.keys()].join(", ")}.`,
      );
    }
    if (match.secret) {
      // §4.5: a config file is a checked-in, world-readable artifact.
      throw new InitConfigError(
        `foxden install: ${path} sets "${key}", which is a secret. ` +
          `Secrets are never read from a config file. Pass ${match.flag} <path> or set ${match.envVar} instead.`,
      );
    }
    if (typeof raw !== "string" && typeof raw !== "number" && typeof raw !== "boolean") {
      throw new InitConfigError(`foxden install: ${path} key "${key}" must be a string, got ${typeof raw}.`);
    }
    out[match.configKey] = match.legacy?.configKey === key && match.legacy.map ? match.legacy.map(String(raw)) : String(raw);
  }

  return out;
}

/** `FOXDEN_*` names an env file may carry that are not a step's, so one file can say products AND answers. Any other
 * `FOXDEN_*` is a typo and is refused; an unprefixed name is somebody else's and is ignored. */
const ENV_FILE_EXTRA_KEYS: readonly string[] = ["FOXDEN_PRODUCTS", "FOXDEN_DISABLED_PRODUCTS", "FOXDEN_TLS_MODE"];

/** The text behind `--env-file <path|->`: `-` is stdin. Reads where the operator is, never on the box. */
async function readEnvFileText(
  fs: FsPort,
  path: string,
  readStdin: () => Promise<string>,
): Promise<{ text: string; mode: number | null }> {
  if (path === "-") return { text: await readStdin(), mode: null };
  if (!(await fs.exists(path))) throw new InitConfigError(`foxden install: --env-file ${path}: no such file`);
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
      `foxden install: ${label} is not KEY=value text:\n` + dump.problems.map((p) => `  ${p}`).join("\n"),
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
        `foxden install: ${label} sets ${key}, which nothing reads.` +
          (near ? ` Did you mean ${near}?` : "") +
          `\n  → the names it takes: ${[...known].join(", ")}`,
      );
    }
    if (known.has(`FOXDEN_${key}`)) {
      throw new InitConfigError(
        `foxden install: ${label} sets ${key}; the wizard reads it as FOXDEN_${key}. Rename it, or drop it.`,
      );
    }
    // Somebody else's variable (an `env` dump carries PATH, HOME, …).
  }
  if (carriesSecret && mode !== null && (mode & 0o044) !== 0) {
    warn(`foxden install: ${path} carries a secret and other users can read it; fix it with \`chmod 600 ${path}\`.`);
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
      errors.push(`foxden install: ${step.flag} needs ${step.flagKind === "file" ? "a file path" : "a value"}`);
      continue;
    }
    values[step.id] = step.legacy?.flag === name && step.legacy.map ? step.legacy.map(value) : value;
  }

  return { values, errors };
}

export interface ResolveInput {
  args: readonly string[];
  env: Record<string, string | undefined>;
  fs: FsPort;
  steps?: readonly InitStep[];
  configPath?: string;
  /** `--env-file`, already read and vetted: the rung between the live environment and foxden.yaml. */
  envFile?: Record<string, string>;
  /** Where `envFile` came from, for the message when a value fails. */
  envFilePath?: string;
  /** The box's suite record (/etc/foxden/suite.env): what it already answers is not asked. */
  suiteRecord?: Readonly<Record<string, string>>;
  /** What the server already holds wins over the suite's defaults. */
  installedAnswers?: Readonly<Answers>;
  /** A person is here: asked for what they alone know, given the answers so far; null when they stopped. Absent: a
   * script, told at once everything it still has to supply. */
  person?: (soFar: Readonly<Answers>) => Promise<Answers | null>;
}

interface ResolveOk {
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
    throw new InitConfigError(`foxden install: ${step.flag} ${path}: no such file`);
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
    `foxden install: --non-interactive, but ${missing.length} required answer${
      missing.length === 1 ? " is" : "s are"
    } missing:`,
    ...lines,
    "Supply each with its flag, its environment variable (in the shell, or one per line in a file",
    "passed as --env-file <path>, or piped to --env-file -), or (non-secrets) foxden.yaml, then re-run.",
  ].join("\n");
}

/** The value of a step's older environment spelling, read the way its current one is. */
function legacyEnv(step: InitStep, env: Readonly<Record<string, string | undefined>> | undefined): string | undefined {
  const name = step.legacy?.envVar;
  const raw = name === undefined ? undefined : env?.[name];
  return raw === undefined || step.legacy?.map === undefined ? raw : step.legacy.map(raw);
}

/** What the suite record answers for a step, or undefined (a blank counts as no answer). A record written before
 * may hold its AI key as `AI_API_KEY`; it still answers the AI key question, which is Admin's. */
function suiteAnswer(step: InitStep, record: Readonly<Record<string, string>> | undefined): string | undefined {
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

const CANCELLED: ResolveFail = { ok: false, exitCode: 130, message: "foxden install: stopped. Nothing was installed." };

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
    if (err !== null) return { ok: false, exitCode: 2, message: `foxden install: ${from}: ${err}` };
    set(step, value, source);
  }

  const open = (): InitStep[] => unresolved.filter((s) => answers[s.id] === undefined);
  if (input.person !== undefined && open().length > 0) {
    const said = await input.person(answers);
    if (said === null) return CANCELLED;
    for (const s of open()) if (said[s.id] !== undefined) set(s, said[s.id]!, "prompt");
  }
  for (const s of open()) {
    // What another answer makes moot (the domain, under `--address hosted`) is blank.
    if (s.skipWhen?.(answers)) set(s, "", "default");
    else {
      const worked = s.derive?.(answers);
      if (worked !== undefined && s.validate(worked) === null) set(s, worked, "default");
      else if (input.person !== undefined && s.generate !== undefined) set(s, s.generate(), "generated");
    }
  }
  // Tuned once the answers it depends on are known (the sign-in method).
  const rest = open().map((s) => ({ ...s, ...s.retune?.(answers) }));
  // One worked out from another answer is not listed beside the answer it waits on: supplying that one settles both.
  const missing = rest.filter((s) => s.defaultValue === undefined && !s.optional && s.derive === undefined);
  if (missing.length > 0) {
    return { ok: false, exitCode: 2, message: missingReport(missing), missing: missing.map((s) => ({ id: s.id, flag: s.flag, envVar: s.envVar })) };
  }
  for (const s of rest) set(s, s.defaultValue ?? "", "default");
  return { ok: true, answers, sources };
}
