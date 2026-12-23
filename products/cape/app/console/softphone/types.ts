/**
 * The console talks to a `SoftphoneAdapter` only; each provider's SDK lives behind one. An adapter never dials a number: it only
 * attaches to a session a server-minted join token authorises.
 */

import type { AudioReport } from "./quality";

export type DriverId = "twilio" | "telnyx";

/**
 * Must stay structurally compatible with the server's `DeviceCredential` in `lib/driver/types.ts`. A response without `driver` is
 * Twilio (see `toDeviceCredential`).
 */
export type DeviceCredential = {
  driver: DriverId;
  token: string;
  expiresAt?: string;
  identity: string;
  ttlSeconds: number;
  edge: string | null;
  /** False where the instance's driver cannot hold; absent = it can. */
  holds?: false;
  /** Absent on an older engine, where it was Telnyx's alone. */
  places?: boolean;
};

export type PreflightResult = "pass" | "pass_relay" | "degraded" | "fail";

export type SoftphoneCallEvent = "accept" | "ended" | "reconnecting" | "reconnected" | "warning" | "error";

/**
 * `quiet-caller` / `quiet-mic` say only that little sound is arriving from that side (Telnyx 31006 / 31005 fire on a caller who is
 * simply silent), never that the line is broken; `media` is a real media problem (RTT, jitter, loss, MOS, ICE, no bytes).
 */
export type CallWarning = { code: string; name: string; kind: "quiet-caller" | "quiet-mic" | "media" };

/**
 * `down`: the provider's connection dropped without the console asking, and the adapter is signing in again on its own; `lost`:
 * its bounded retries gave up. A call already in progress follows its own events meanwhile.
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
  /** Cheap, synchronous, never throws: the console pulls it on its own clock. */
  levels(): CallLevels;
  on(event: SoftphoneCallEvent, listener: (detail?: unknown) => void): void;
  /** The callee answered, open the microphone an `attach(…, { micAtAnswer: true })` kept closed. Idempotent. */
  openMic?(): void;
  audioReport?(): AudioReport | null;
  /** The name of the microphone the call sends from, or null while it has none (or the browser hides it). */
  microphone?(): string | null;
}

export interface SoftphoneAdapter {
  init(credential: DeviceCredential): Promise<void>;
  preflight(credential: DeviceCredential, signal: AbortSignal): Promise<PreflightResult>;
  /** Never dials a number. */
  attach(joinToken: string, options?: { micAtAnswer?: boolean }): Promise<SoftphoneCall>;
  updateCredential(credential: DeviceCredential): void;
  audioSuspended(): boolean;
  on(event: "error" | "credentialWillExpire", listener: (detail?: unknown) => void): void;
  on(event: "line", listener: (detail: LineEvent) => void): void;
  /**
   * The output the call plays through (an `enumerateDevices` id), or the system default when null. A device that is
   * gone leaves the default.
   */
  setSpeaker?(deviceId: string | null): void;
  /**
   * The microphone (an `enumerateDevices` id), or the system default when null, from the next call on. A device that is
   * gone opens the default, never fails the call.
   */
  setMicrophone?(deviceId: string | null): void;
  setCallerVolume?(db: number): void;
  /**
   * "Test my headset": a call to the echo line with her real microphone. Needs a preflight-purpose credential and no
   * `init`; it calls no one. Twilio only.
   */
  echo?(credential: DeviceCredential): Promise<SoftphoneCall>;
  /** Drop the phone line and register it again (bounded, reported through `line`): the console found it dead. */
  reconnect(reason: string): void;
  destroy(): void;
}

/** Keeps the token route's response as the server sends it; no `driver` means Twilio. */
export function toDeviceCredential(raw: Omit<DeviceCredential, "driver"> & { driver?: DriverId }): DeviceCredential {
  return { ...raw, driver: raw.driver ?? "twilio" };
}
