/**
 * Client-safe. The server sees an id, two sealed strings and times; the title, words and notes are inside
 * `head` and `body`, sealed in the browser (./vault.ts).
 */
import type { VaultRecord } from "./vault";

/** `sec_` and 32 hex characters, made by the browser. */
export const SECRET_ID = /^sec_[0-9a-f]{32}$/;
export const newSecretId = () => `sec_${crypto.randomUUID().replace(/-/g, "")}`;

/** In base64 characters. A four-hour call's words are well under 1 MB. */
export const SECRET_MAX_PART_CHARS = 4 * 1024 * 1024;
/** Under the edge's and Next's body limits, with room for the JSON. */
export const SECRET_MAX_BODY_BYTES = 9 * 1024 * 1024;
export const SECRET_MAX_VAULT_BYTES = 64 * 1024;
export const SECRET_MAX_MEETINGS = 2000;

export interface SecretHead {
  title: string;
  /** ISO. */
  startedAt: string;
  durationSec: number;
  /** `live` while a capture is still writing it from some tab. */
  state: "live" | "done";
}

export type SecretSpeaker = "you" | "others";

/** Seconds from the start of the capture. */
export interface SecretLine {
  id: string;
  speaker: SecretSpeaker;
  start: number;
  end: number;
  text: string;
}

export interface SecretBody {
  lines: SecretLine[];
  notes: string;
}

export interface SecretMeetingRow {
  id: string;
  head: string;
  body?: string;
  createdAt: string;
  updatedAt: string;
}

// GET /api/secret/vault → { vault: VaultRecord | null, userId, rpId }
// PUT /api/secret/vault { vault: VaultRecord } → { ok: true }
// GET /api/secret/meetings → { meetings: SecretMeetingRow[] } (heads only)
// GET /api/secret/meetings/<id> → { meeting: SecretMeetingRow } (with body)
// PUT /api/secret/meetings/<id> { head, body } → { ok: true, updatedAt }
// DELETE /api/secret/meetings/<id> → { ok: true }

export interface SecretVaultResponse {
  vault: VaultRecord | null;
  /** Bound into every wrap, so one person's wrapped key never opens for another. */
  userId: string;
  /** `PASSKEY_RP_ID` (lib/deployment.ts `passkeyRpId`); null when unset, and passkeys use the page's own address. */
  rpId: string | null;
}
export interface SecretListResponse {
  meetings: SecretMeetingRow[];
}
export interface SecretMeetingResponse {
  meeting: SecretMeetingRow;
}
export interface PutSecretMeetingRequest {
  head: string;
  body: string;
}
export interface PutSecretMeetingResponse {
  ok: true;
  updatedAt: string;
}
