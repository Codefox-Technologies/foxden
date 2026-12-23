/**
 * The server only ever receives what ./vault.ts sealed. The opened vault is in memory only: it survives moving
 * between Arctic's pages, and closes on Lock, on sign-out (a reload) and after IDLE_LOCK_MS.
 */
import { useSyncExternalStore } from "react";
import { withBasePath } from "@codefox/shared/http/base-path";
import {
  type PutSecretMeetingResponse,
  type SecretBody,
  type SecretHead,
  type SecretListResponse,
  type SecretMeetingResponse,
  type SecretMeetingRow,
  type SecretVaultResponse,
} from "./contract";
import {
  addPasskey,
  b64,
  createVault,
  isVaultRecord,
  openJson,
  openWithPasskey,
  openWithRecoveryCode,
  prfSalt,
  replaceRecoveryCode,
  sealJson,
  unb64,
  type OpenVault,
  type VaultPasskey,
  type VaultRecord,
} from "./vault";

/** Said to the person as it is. */
export class SecretError extends Error {}

const IDLE_LOCK_MS = 30 * 60_000;

export interface SecretVaultState {
  /** `unknown` until the server has answered. */
  phase: "unknown" | "none" | "locked" | "open";
  /** Known for sure only by trying. */
  passkeysLikely: boolean;
}

let state: SecretVaultState = { phase: "unknown", passkeysLikely: true };
let record: VaultRecord | null = null;
let vault: OpenVault | null = null;
let userId: string | null = null;
/** `PASSKEY_RP_ID`, from the server. */
let configuredRpId: string | null = null;
let idleTimer: ReturnType<typeof setTimeout> | null = null;
const listeners = new Set<() => void>();

function set(change: Partial<SecretVaultState>): void {
  state = { ...state, ...change };
  for (const l of listeners) l();
}

const SERVER_STATE: SecretVaultState = { phase: "unknown", passkeysLikely: true };
export function useSecretVault(): SecretVaultState {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => state,
    () => SERVER_STATE,
  );
}

export function touchSecretVault(): void {
  if (!vault) return;
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = setTimeout(lockSecretVault, IDLE_LOCK_MS);
}

export function lockSecretVault(): void {
  if (secretCaptureBusy?.()) return;
  vault?.raw.fill(0);
  vault = null;
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = null;
  if (record) set({ phase: "locked" });
}

/** A live capture keeps the vault open, because it has to keep sealing. ./capture.ts registers this. */
let secretCaptureBusy: (() => boolean) | null = null;
export function registerCaptureBusy(fn: () => boolean): void {
  secretCaptureBusy = fn;
}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(withBasePath(path), { cache: "no-store", ...init, headers: { "Content-Type": "application/json", ...init?.headers } });
  const body = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new SecretError(body.error ?? "The server couldn't be reached. Try again.");
  return body;
}

export async function loadSecretVault(): Promise<void> {
  set({ passkeysLikely: typeof PublicKeyCredential !== "undefined" && typeof navigator.credentials?.create === "function" });
  const { vault: v, userId: who, rpId } = await call<SecretVaultResponse>("/api/secret/vault");
  if (userId && userId !== who) lockSecretVault();
  userId = who;
  configuredRpId = rpId ?? null;
  // Asked now, so a passkey call never waits on it after the click that started it.
  if (configuredRpId) void relatedOriginsSupported();
  record = v && isVaultRecord(v) ? v : null;
  set({ phase: !record ? "none" : vault ? "open" : "locked" });
}

function need(): { uid: string; rec: VaultRecord; open: OpenVault } {
  if (!userId || !record || !vault) throw new SecretError("Unlock your encrypted meetings first.");
  touchSecretVault();
  return { uid: userId, rec: record, open: vault };
}

const NO_PRF =
  "This passkey can't hold a key for encrypted meetings. Use Chrome, Edge or Safari with your computer's or phone's passkeys (iCloud Keychain or Google Password Manager), or unlock with your recovery code.";

function prfOutput(cred: PublicKeyCredential): ArrayBuffer {
  const out = (cred.getClientExtensionResults() as { prf?: { results?: { first?: BufferSource } } }).prf?.results?.first;
  if (!out) throw new SecretError(NO_PRF);
  return out instanceof ArrayBuffer ? out : (out as ArrayBufferView).buffer.slice(0) as ArrayBuffer;
}

/**
 * A passkey belongs to one RP ID. Arctic's is the configured one (`PASSKEY_RP_ID`) when set, so a passkey keeps working
 * after Arctic moves address: the browser then asks `https://<rpId>/.well-known/webauthn` whether this page's origin
 * may use it (Related Origin Requests), which a browser without that support never does.
 */
let relatedOrigins: Promise<boolean> | null = null;
function relatedOriginsSupported(): Promise<boolean> {
  relatedOrigins ??= (async () => {
    const pkc = PublicKeyCredential as unknown as { getClientCapabilities?: () => Promise<Record<string, boolean | undefined>> };
    return (await pkc.getClientCapabilities?.())?.relatedOrigins === true;
  })().catch(() => false);
  return relatedOrigins;
}

export interface RpContext {
  configured: string | null;
  host: string;
  related: boolean;
}

const usable = (rp: string, c: RpContext) => rp === c.host || (rp === c.configured && c.related);

/** Where a new passkey is made: the configured RP ID when this browser can use it here, else this address. */
export function createRpId(c: RpContext): string {
  return c.configured && usable(c.configured, c) ? c.configured : c.host;
}

/** A passkey saved without one was made at the configured RP ID if there is one, else at this address. */
const effectiveRpId = (p: VaultPasskey, c: RpContext) => p.rpId ?? c.configured ?? c.host;

/** The passkeys this browser can ask for here, one group per RP ID, the configured one first. */
export function unlockGroups(passkeys: VaultPasskey[], c: RpContext): { rpId: string; ids: string[] }[] {
  const groups = new Map<string, string[]>();
  for (const p of passkeys) {
    const rp = effectiveRpId(p, c);
    if (usable(rp, c)) groups.set(rp, [...(groups.get(rp) ?? []), p.credentialId]);
  }
  return [...groups].map(([rpId, ids]) => ({ rpId, ids })).sort((a, b) => Number(b.rpId === c.configured) - Number(a.rpId === c.configured));
}

export const NO_PASSKEY_HERE =
  "This browser can't use your passkey at this address. Unlock with your recovery code, then add a passkey here.";

async function rpContext(): Promise<RpContext> {
  return { configured: configuredRpId, host: location.hostname, related: configuredRpId ? await relatedOriginsSupported() : false };
}

/** `ids` limits the choice to passkeys that already open the vault. */
async function evaluate(rpId: string, ids?: string[]): Promise<{ credentialId: string; output: ArrayBuffer }> {
  const cred = (await navigator.credentials
    .get({
      publicKey: {
        challenge: crypto.getRandomValues(new Uint8Array(32)),
        rpId,
        userVerification: "required",
        timeout: 120_000,
        ...(ids ? { allowCredentials: ids.map((id) => ({ type: "public-key" as const, id: unb64(id) })) } : {}),
        extensions: { prf: { eval: { first: await prfSalt() } } } as AuthenticationExtensionsClientInputs,
      },
    })
    .catch(cancelled)) as PublicKeyCredential;
  return { credentialId: b64(new Uint8Array(cred.rawId)), output: prfOutput(cred) };
}

function cancelled(err: unknown): never {
  if (err instanceof DOMException && (err.name === "NotAllowedError" || err.name === "AbortError")) {
    throw new SecretError("The passkey was cancelled.");
  }
  throw err instanceof SecretError ? err : new SecretError(err instanceof Error ? err.message : "The passkey didn't work.");
}

/** Then asks it once for its key: creation alone is not reliable for PRF. */
async function newPasskey(email: string): Promise<{ credentialId: string; output: ArrayBuffer; rpId: string }> {
  const rpId = createRpId(await rpContext());
  const cred = (await navigator.credentials
    .create({
      publicKey: {
        challenge: crypto.getRandomValues(new Uint8Array(32)),
        rp: { id: rpId, name: "Arctic encrypted meetings" },
        user: { id: crypto.getRandomValues(new Uint8Array(16)), name: email, displayName: `${email} (encrypted meetings)` },
        pubKeyCredParams: [
          { type: "public-key", alg: -7 },
          { type: "public-key", alg: -257 },
        ],
        authenticatorSelection: { residentKey: "required", userVerification: "required" },
        timeout: 120_000,
        extensions: { prf: {} } as AuthenticationExtensionsClientInputs,
      },
    })
    .catch(cancelled)) as PublicKeyCredential;
  const credentialId = b64(new Uint8Array(cred.rawId));
  const enabled = (cred.getClientExtensionResults() as { prf?: { enabled?: boolean } }).prf?.enabled;
  if (enabled === false) throw new SecretError(NO_PRF);
  return { ...(await evaluate(rpId, [credentialId])), rpId };
}

/** Returns the recovery code, to show once. */
export async function setUpSecretVault(email: string): Promise<string> {
  if (!userId) throw new SecretError("Sign in first.");
  const passkey = await newPasskey(email);
  const made = await createVault(userId, { credentialId: passkey.credentialId, prfOutput: passkey.output, rpId: passkey.rpId });
  await call("/api/secret/vault", { method: "PUT", body: JSON.stringify({ vault: made.record }) });
  record = made.record;
  vault = made.vault;
  touchSecretVault();
  set({ phase: "open" });
  return made.recoveryCode;
}

export async function unlockWithPasskey(): Promise<void> {
  if (!userId || !record) throw new SecretError("Set up encrypted meetings first.");
  const groups = unlockGroups(record.passkeys, await rpContext());
  if (!groups.length) throw new SecretError(NO_PASSKEY_HERE);
  // One RP ID a call: the next group is asked for when the person finds no passkey in, or says no to, the one before.
  let got: { credentialId: string; output: ArrayBuffer } | null = null;
  for (const g of groups.slice(0, -1)) {
    got = await evaluate(g.rpId, g.ids).catch(() => null);
    if (got) break;
  }
  const last = groups[groups.length - 1];
  const { credentialId, output } = got ?? (await evaluate(last.rpId, last.ids));
  vault = await openWithPasskey(userId, record, credentialId, output).catch((e: Error) => {
    throw new SecretError(e.message);
  });
  touchSecretVault();
  set({ phase: "open" });
}

export async function unlockWithRecoveryCode(code: string): Promise<void> {
  if (!userId || !record) throw new SecretError("Set up encrypted meetings first.");
  vault = await openWithRecoveryCode(userId, record, code).catch((e: Error) => {
    throw new SecretError(e.message);
  });
  touchSecretVault();
  set({ phase: "open" });
}

export async function addSecretPasskey(email: string): Promise<void> {
  const { uid, rec, open } = need();
  const passkey = await newPasskey(email);
  const next = await addPasskey(uid, rec, open, passkey.credentialId, passkey.output, passkey.rpId);
  await call("/api/secret/vault", { method: "PUT", body: JSON.stringify({ vault: next }) });
  record = next;
}

/** The old code stops working. */
export async function newSecretRecoveryCode(): Promise<string> {
  const { uid, rec, open } = need();
  const { record: next, recoveryCode } = await replaceRecoveryCode(uid, rec, open);
  await call("/api/secret/vault", { method: "PUT", body: JSON.stringify({ vault: next }) });
  record = next;
  return recoveryCode;
}

export const secretPasskeyCount = () => record?.passkeys.length ?? 0;

export interface SecretListItem extends SecretHead {
  id: string;
  createdAt: string;
  updatedAt: string;
}

/** A row this vault cannot open is shown as such, never hidden. */
export async function listSecretMeetings(): Promise<(SecretListItem | { id: string; createdAt: string; updatedAt: string; unreadable: true })[]> {
  const { open } = need();
  const { meetings } = await call<SecretListResponse>("/api/secret/meetings");
  return Promise.all(
    meetings.map(async (m) => {
      try {
        return { id: m.id, createdAt: m.createdAt, updatedAt: m.updatedAt, ...(await openJson<SecretHead>(open, m.id, "head", m.head)) };
      } catch {
        return { id: m.id, createdAt: m.createdAt, updatedAt: m.updatedAt, unreadable: true as const };
      }
    }),
  );
}

export async function readSecretMeeting(id: string): Promise<{ head: SecretHead; body: SecretBody; updatedAt: string }> {
  const { open } = need();
  const { meeting } = await call<SecretMeetingResponse>(`/api/secret/meetings/${id}`);
  return openRow(open, meeting);
}

async function openRow(open: OpenVault, m: SecretMeetingRow): Promise<{ head: SecretHead; body: SecretBody; updatedAt: string }> {
  try {
    return {
      head: await openJson<SecretHead>(open, m.id, "head", m.head),
      body: await openJson<SecretBody>(open, m.id, "body", m.body ?? ""),
      updatedAt: m.updatedAt,
    };
  } catch {
    throw new SecretError("This encrypted meeting can't be opened with your key. It may be damaged.");
  }
}

export async function saveSecretMeeting(id: string, head: SecretHead, body: SecretBody, init?: { keepalive?: boolean }): Promise<string> {
  const { open } = need();
  const payload = JSON.stringify({ head: await sealJson(open, id, "head", head), body: await sealJson(open, id, "body", body) });
  const res = await call<PutSecretMeetingResponse>(`/api/secret/meetings/${id}`, { method: "PUT", body: payload, keepalive: init?.keepalive && payload.length < 60_000 });
  return res.updatedAt;
}

export async function deleteSecretMeeting(id: string): Promise<void> {
  need();
  await call(`/api/secret/meetings/${id}`, { method: "DELETE" });
}
