/**
 * The browser softphone seam (`05` v3 §6, DR-telnyx §4.2). The console talks
 * to a `SoftphoneAdapter` only; each provider's SDK lives behind one of these.
 * SP-1: an adapter never dials a number, it only attaches to a session a
 * server-minted join token authorises.
 */

import type { AudioReport } from "./quality";

export type DriverId = "twilio" | "telnyx";

/**
 * What `/api/agent/device-token` returns, with the driver it was minted for.
 * Structurally compatible with the server's `DeviceCredential` in
 * `lib/driver/types.ts`; a response without `driver` predates the driver seam
 * and is Twilio (see `toDeviceCredential`).
 */
export type DeviceCredential = {
  driver: DriverId;
  token: string;
  /** ISO 8601; absent on a response that predates the driver seam. */
  expiresAt?: string;
  identity: string;
  ttlSeconds: number;
  edge: string | null;
  /** Review E0 A1: false where the instance's driver cannot hold (Telnyx until slice 4); absent = it can. */
  holds?: false;
  /** Twilio parity: whether this line places outbound calls (the driver's evidence or the spike's seam); absent on an
   * older engine, where it was Telnyx's alone. */
  places?: boolean;
};

export type PreflightResult = "pass" | "pass_relay" | "degraded" | "fail";

export type SoftphoneCallEvent = "accept" | "ended" | "reconnecting" | "reconnected" | "warning" | "error";

/**
 * A call's quality warning, as the adapter names it (EC queue): `quiet-caller` / `quiet-mic` say only that
 * little sound is arriving from that side (Telnyx 31006 / 31005 fire on a caller who is simply silent), never that
 * the line is broken; `media` is everything else (RTT, jitter, loss, MOS, ICE, no bytes), a real media problem.
 */
export type CallWarning = { code: string; name: string; kind: "quiet-caller" | "quiet-mic" | "media" };

/**
 * The phone line itself (EC console watchdog): `down` when the provider's connection dropped without the console
 * asking (a socket close, a punt, a lost registration), the adapter is registering again on its own; `up` once
 * it is; `lost` when its bounded retries gave up. A call already in progress follows its own events meanwhile.
 */
export type LineEvent = { state: "down"; reason: string } | { state: "up" } | { state: "lost"; reason: string };

/** The call's sound levels now, in RMS dBFS: `local` = the agent's mic, `remote` = the caller. `null` = can't measure. */
export type CallLevels = { local: number | null; remote: number | null };

export interface SoftphoneCall {
  /** Right after `attach` the call may already have been answered or ended. */
  status(): "connecting" | "open" | "closed";
  mute(on: boolean): void;
  isMuted(): boolean;
  sendDigits(digits: string): void;
  hangup(): void;
  /** Pulled by the console on its own clock (EC §3); cheap, synchronous, never throws. */
  levels(): CallLevels;
  on(event: SoftphoneCallEvent, listener: (detail?: unknown) => void): void;
  /** CC-30: the callee answered, open the microphone an `attach(…, { micAtAnswer: true })` kept closed. Idempotent. */
  openMic?(): void;
  /** CC-44: what the browser measured of the call's sound (`quality.ts`), for the console to file at its end; null before
   * its first reading. */
  audioReport?(): AudioReport | null;
}

export interface SoftphoneAdapter {
  /** Create the phone. Resolves without one if `destroy()` came first. */
  init(credential: DeviceCredential): Promise<void>;
  /** Network/media check with its own (preflight-purpose) credential; needs no `init`. */
  preflight(credential: DeviceCredential, signal: AbortSignal): Promise<PreflightResult>;
  /** Join the session the join token authorises. Never dials a number (SP-1). */
  attach(joinToken: string, options?: { micAtAnswer?: boolean }): Promise<SoftphoneCall>;
  updateCredential(credential: DeviceCredential): void;
  /** Browser audio is suspended until a user gesture. */
  audioSuspended(): boolean;
  on(event: "error" | "credentialWillExpire", listener: (detail?: unknown) => void): void;
  on(event: "line", listener: (detail: LineEvent) => void): void;
  /** The call's sound plays through this output (an `enumerateDevices` id), or the system default when
   * null. Twilio only; a device that is gone leaves the default. */
  setSpeaker?(deviceId: string | null): void;
  /** How loud the caller's voice plays, in dB (`leveller.ts` `CALLER_VOLUME`), at once and on later calls. */
  setCallerVolume?(db: number): void;
  /** "Test my headset", a call to the echo line (the pre-flight app's `<Echo/>`) with her real microphone,
   * through the chosen speaker, so she hears her own voice the way a caller's reaches her. Needs a preflight-purpose
   * credential and no `init`; it calls no one. Twilio only. */
  echo?(credential: DeviceCredential): Promise<SoftphoneCall>;
  /** Drop the phone line and register it again (bounded, reported through `line`): the console found it dead. */
  reconnect(reason: string): void;
  destroy(): void;
}

/** Keeps the token route's response as the server sends it; no `driver` means Twilio. */
export function toDeviceCredential(raw: Omit<DeviceCredential, "driver"> & { driver?: DriverId }): DeviceCredential {
  return { ...raw, driver: raw.driver ?? "twilio" };
}
