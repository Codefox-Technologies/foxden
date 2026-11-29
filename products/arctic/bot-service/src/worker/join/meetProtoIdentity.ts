import type { Page } from "playwright";

/**
 * Phase 4: deterministic speaker identity from Meet's own protobufs.
 *
 * Google Meet announces, over its `collections` WebRTC data channel and the
 * SyncMeetingSpaceCollections RPC, which audio stream id (the CSRC, as a
 * decimal string) belongs to which device, and which device belongs to which
 * display name. Reading that mapping makes CSRC → participant resolution a
 * lookup instead of an inference: a CSRC Meet never announced is
 * infrastructure (the shared "bridge" source) and is simply not a speaker.
 *
 * Provenance: the field numbers are facts about Meet's wire format. They were
 * first located by reading the Attendee project (Elastic License 2.0). No
 * Attendee code is used: the reader, the message walks and their names were
 * written for Arctic. The device-output numbers were then checked against
 * bytes captured from a live call (95a1ece50), and the roster
 * numbers by production transcripts. This module is the one place they live.
 * Unknown fields are skipped by wire type, which keeps the decoder tolerant of
 * Meet schema drift, and both decode failures and successes are counted so
 * the lane fails loudly, never silently.
 *
 * The page hook reads metadata only: stream ids, device ids and roster names —
 * the same names the DOM lane already scrapes. It never reads audio bytes,
 * SDP, ICE, or the meeting URL path. Names must never be logged in Node.
 */

export interface MeetProtoAudioStream {
  /** Meet's announced stream id for an audio output — the CSRC in decimal. */
  streamId: string;
  deviceId: string;
}

export interface MeetProtoUser {
  deviceId: string;
  name: string;
}

export interface MeetProtoIdentityHealth {
  datachannels: number;
  /** Raw message events that arrived on hooked collections channels. */
  channelMessages: number;
  collectionEvents: number;
  fetchRosters: number;
  /** Decode failures, split by transport so a dead lane is unambiguous. */
  channelDecodeErrors: number;
  fetchDecodeErrors: number;
  /** Distinct datachannel labels observed (bounded; labels only, no data). */
  channelLabels: string[];
}

export interface MeetProtoIdentitySnapshot {
  version: 1;
  /** Random per-document token — identity scope, never a log field. */
  documentEpoch: string;
  frameOrigin: string;
  seq: number;
  observedAtMs: number;
  audioStreams: MeetProtoAudioStream[];
  users: MeetProtoUser[];
  health: MeetProtoIdentityHealth;
  /** Present only when debugRawSamples > 0 — see that option's privacy note. */
  debugRaw?: string[];
  debugInflated?: string[];
}

export interface MeetProtoIdentityPageOptions {
  bindingName: string;
  /** Coalesce rapid collection events into one snapshot per window. */
  debounceMs: number;
  /** Bound on retained stream/user entries — far above any real meeting. */
  maxEntries: number;
  /**
   * Local-canary diagnostics only: capture the first N raw collections
   * payloads (base64, pre- and post-inflate) in snapshots so the decoder can
   * be fixed offline against real bytes. 0 (the default) captures nothing.
   * Payloads contain roster names — never enable where snapshots are logged.
   */
  debugRawSamples?: number;
}

export type MeetProtoIdentitySubscriber = (
  snapshot: MeetProtoIdentitySnapshot
) => void | Promise<void>;

export interface MeetProtoIdentityHandle {
  subscribe(subscriber: MeetProtoIdentitySubscriber): () => void;
  stop(): Promise<void>;
}

export interface InstallMeetProtoIdentityOptions {
  onSnapshot?: MeetProtoIdentitySubscriber;
  warn?: (message: string) => void;
  debounceMs?: number;
  maxEntries?: number;
  /** See MeetProtoIdentityPageOptions.debugRawSamples — local canary only. */
  debugRawSamples?: number;
}

const BINDING_PREFIX = "__cfxMeetProtoIdentityEmit_";
const DEFAULT_DEBOUNCE_MS = 500;
const DEFAULT_MAX_ENTRIES = 512;

/**
 * Runs inside the Meet page. Serialized with fn.toString() — it must stay
 * fully self-contained: no imports, no outer-scope references, globals only.
 */
function setupMeetProtoIdentityPage(opts: MeetProtoIdentityPageOptions): void {
  try {
    const root = globalThis as unknown as Record<string, unknown> & Window;
    const SYNC_URL =
      "https://meet.google.com/$rpc/google.rtc.meetings.v1.MeetingSpaceService/SyncMeetingSpaceCollections";
    const documentEpoch =
      Math.random().toString(36).slice(2, 10) +
      "-" +
      Math.random().toString(36).slice(2, 10);

    const streamToDevice = new Map<string, string>();
    const deviceToName = new Map<string, string>();
    const health = {
      datachannels: 0,
      channelMessages: 0,
      collectionEvents: 0,
      fetchRosters: 0,
      channelDecodeErrors: 0,
      fetchDecodeErrors: 0,
    };
    const channelLabels = new Set<string>();
    let seq = 0;
    let stopped = false;
    let emitTimer: ReturnType<typeof setTimeout> | null = null;
    const debugLimit = opts.debugRawSamples ?? 0;
    const debugRaw: string[] = [];
    const debugInflated: string[] = [];
    const toBase64 = (bytes: Uint8Array): string => {
      let binary = "";
      for (let i = 0; i < bytes.length; i += 0x8000) {
        binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      }
      return btoa(binary);
    };
    const captureDebug = (into: string[], bytes: Uint8Array): void => {
      if (debugLimit <= 0 || into.length >= debugLimit) return;
      if (bytes.length > 262_144) return;
      into.push(toBase64(bytes));
    };

    /* ---------- minimal protobuf reader (varint + length-delimited) ---------- */

    interface Field {
      fieldNumber: number;
      wireType: number;
      varint?: number;
      bytes?: Uint8Array;
    }

    const readFields = (bytes: Uint8Array): Field[] => {
      const fields: Field[] = [];
      let pos = 0;
      const readVarint = (): number => {
        let result = 0;
        let shift = 0;
        for (;;) {
          if (pos >= bytes.length) throw new Error("varint eof");
          const byte = bytes[pos++];
          // Bitwise ops truncate at 32 bits; use multiplication so 64-bit ids
          // at least stay monotonic instead of wrapping (we only read small
          // enums ourselves, but the skipper walks every field).
          result += (byte & 0x7f) * Math.pow(2, shift);
          if ((byte & 0x80) === 0) return result;
          shift += 7;
          if (shift > 63) throw new Error("varint too long");
        }
      };
      while (pos < bytes.length) {
        const tag = readVarint();
        const fieldNumber = Math.floor(tag / 8);
        const wireType = tag % 8;
        if (fieldNumber <= 0) throw new Error("bad field");
        if (wireType === 0) {
          fields.push({ fieldNumber, wireType, varint: readVarint() });
        } else if (wireType === 1) {
          pos += 8;
          if (pos > bytes.length) throw new Error("i64 eof");
        } else if (wireType === 2) {
          const length = readVarint();
          if (pos + length > bytes.length) throw new Error("bytes eof");
          fields.push({
            fieldNumber,
            wireType,
            bytes: bytes.subarray(pos, pos + length),
          });
          pos += length;
        } else if (wireType === 5) {
          pos += 4;
          if (pos > bytes.length) throw new Error("i32 eof");
        } else {
          throw new Error("wire type " + wireType);
        }
      }
      return fields;
    };

    const sub = (fields: Field[], fieldNumber: number): Uint8Array[] =>
      fields
        .filter((f) => f.fieldNumber === fieldNumber && f.bytes)
        .map((f) => f.bytes as Uint8Array);

    const text = (fields: Field[], fieldNumber: number): string | null => {
      const raw = sub(fields, fieldNumber)[0];
      if (!raw) return null;
      try {
        return new TextDecoder().decode(raw);
      } catch {
        return null;
      }
    };

    const number = (fields: Field[], fieldNumber: number): number | null => {
      const field = fields.find(
        (f) => f.fieldNumber === fieldNumber && f.varint !== undefined
      );
      return field ? (field.varint as number) : null;
    };

    /* ------------------- Meet message walks (see module doc) ------------------- */

    const recordDeviceOutputs = (outputList: Uint8Array): void => {
      for (const output of sub(readFields(outputList), 2)) {
        const fields = readFields(output);
        const outputType = number(fields, 2);
        const streamId = text(fields, 4);
        const deviceId = text(fields, 6);
        if (outputType !== 1 || !streamId || !deviceId) continue;
        if (streamToDevice.size >= opts.maxEntries && !streamToDevice.has(streamId)) continue;
        streamToDevice.set(streamId, deviceId);
      }
    };

    const recordUsers = (roster: Uint8Array): void => {
      for (const user of sub(readFields(roster), 2)) {
        const fields = readFields(user);
        const deviceId = text(fields, 1);
        // Display name (29) when Meet sends one, else the full name (2).
        const name = text(fields, 29) || text(fields, 2);
        if (!deviceId || !name) continue;
        if (deviceToName.size >= opts.maxEntries && !deviceToName.has(deviceId)) continue;
        deviceToName.set(deviceId, name);
      }
    };

    const readCollectionsMessage = (bytes: Uint8Array): void => {
      // body(1) > section(2) > { device outputs(3), roster holder(13) > roster(1) }
      for (const body of sub(readFields(bytes), 1)) {
        for (const section of sub(readFields(body), 2)) {
          const fields = readFields(section);
          for (const outputList of sub(fields, 3)) recordDeviceOutputs(outputList);
          for (const holder of sub(fields, 13)) {
            for (const roster of sub(readFields(holder), 1)) recordUsers(roster);
          }
        }
      }
    };

    const readSyncResponse = (bytes: Uint8Array): void => {
      // response > roster holder(2) > roster(2)
      for (const holder of sub(readFields(bytes), 2)) {
        for (const roster of sub(readFields(holder), 2)) recordUsers(roster);
      }
    };

    /* ------------------------------ emission ------------------------------ */

    const emitNow = (): void => {
      emitTimer = null;
      if (stopped) return;
      const binding = root[opts.bindingName];
      if (typeof binding !== "function") return;
      seq += 1;
      const snapshot = {
        version: 1,
        documentEpoch,
        frameOrigin: location.origin,
        seq,
        observedAtMs: Date.now(),
        audioStreams: Array.from(streamToDevice, ([streamId, deviceId]) => ({
          streamId,
          deviceId,
        })),
        users: Array.from(deviceToName, ([deviceId, name]) => ({
          deviceId,
          name,
        })),
        health: {
          datachannels: health.datachannels,
          channelMessages: health.channelMessages,
          collectionEvents: health.collectionEvents,
          fetchRosters: health.fetchRosters,
          channelDecodeErrors: health.channelDecodeErrors,
          fetchDecodeErrors: health.fetchDecodeErrors,
          channelLabels: Array.from(channelLabels).slice(0, 8),
        },
        ...(debugRaw.length ? { debugRaw: debugRaw.slice() } : {}),
        ...(debugInflated.length ? { debugInflated: debugInflated.slice() } : {}),
      };
      try {
        void (binding as (payload: unknown) => unknown)(snapshot);
      } catch {
        /* binding teardown race — the next emit retries */
      }
    };

    const scheduleEmit = (): void => {
      if (stopped || emitTimer !== null) return;
      emitTimer = setTimeout(emitNow, opts.debounceMs);
    };

    /* ---------------------------- decompression ---------------------------- */

    const inflateWith = async (
      bytes: Uint8Array,
      format: string
    ): Promise<Uint8Array> => {
      const Decompression = root.DecompressionStream as
        | (new (format: string) => { writable: WritableStream<Uint8Array>; readable: ReadableStream<Uint8Array> })
        | undefined;
      if (!Decompression) throw new Error("no DecompressionStream");
      const stream = new Decompression(format);
      const writer = stream.writable.getWriter();
      void writer.write(bytes).catch(() => {});
      void writer.close().catch(() => {});
      const reader = stream.readable.getReader();
      const chunks: Uint8Array[] = [];
      let total = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          chunks.push(value);
          total += value.length;
        }
      }
      const out = new Uint8Array(total);
      let offset = 0;
      for (const chunk of chunks) {
        out.set(chunk, offset);
        offset += chunk.length;
      }
      return out;
    };

    const handleChannelMessage = async (data: unknown): Promise<void> => {
      health.channelMessages += 1;
      scheduleEmit();
      try {
        // Blob-typed channels (spec default) need an async read first.
        const asBlob = data as { arrayBuffer?: () => Promise<ArrayBuffer> } | null;
        if (asBlob && typeof asBlob.arrayBuffer === "function") {
          data = await asBlob.arrayBuffer();
        }
        // Realm-safe: `instanceof ArrayBuffer` fails on buffers from another
        // JS realm, so duck-type on byteLength/buffer instead.
        let raw: Uint8Array | null = null;
        const candidate = data as
          | { byteLength?: unknown; buffer?: unknown; byteOffset?: unknown }
          | null
          | undefined;
        if (candidate && typeof candidate.byteLength === "number") {
          if (candidate.buffer && typeof candidate.buffer === "object") {
            raw = new Uint8Array(
              candidate.buffer as ArrayBufferLike,
              (candidate.byteOffset as number) || 0,
              candidate.byteLength
            );
          } else {
            raw = new Uint8Array(candidate as unknown as ArrayBufferLike);
          }
        }
        if (!raw || raw.length === 0) return;
        captureDebug(debugRaw, raw);
        // Live Meet gzips these (1f 8b magic, verified from captured traffic);
        // zlib and raw-deflate kept as fallbacks against format drift.
        let decoded: Uint8Array | null = null;
        for (const format of ["gzip", "deflate", "deflate-raw"]) {
          try {
            decoded = await inflateWith(raw, format);
            break;
          } catch {
            decoded = null;
          }
        }
        if (!decoded) decoded = raw;
        captureDebug(debugInflated, decoded);
        readCollectionsMessage(decoded);
        health.collectionEvents += 1;
        scheduleEmit();
      } catch {
        health.channelDecodeErrors += 1;
        scheduleEmit();
      }
    };

    /* ------------------------------- hooks ------------------------------- */

    const hookChannel = (channel: {
      label?: string;
      addEventListener?: (type: string, fn: (event: unknown) => void) => void;
    }): void => {
      if (!channel) return;
      if (typeof channel.label === "string" && channelLabels.size < 8) {
        channelLabels.add(channel.label);
      }
      if (channel.label !== "collections") return;
      health.datachannels += 1;
      channel.addEventListener?.("message", (message) => {
        void handleChannelMessage((message as { data?: unknown }).data);
      });
    };

    const hookPeerConnection = (pc: {
      addEventListener?: (type: string, fn: (event: unknown) => void) => void;
      createDataChannel?: (...args: unknown[]) => unknown;
    }): void => {
      try {
        // Meet may open `collections` in either direction: hook channels the
        // page CREATES as well as ones announced by the remote side.
        const originalCreate = pc.createDataChannel?.bind(pc);
        if (originalCreate) {
          pc.createDataChannel = (...args: unknown[]) => {
            const channel = originalCreate(...args);
            try {
              hookChannel(channel as Parameters<typeof hookChannel>[0]);
            } catch {
              /* the identity lane is optional — never break Meet's channel */
            }
            return channel;
          };
        }
      } catch {
        /* ditto */
      }
      try {
        pc.addEventListener?.("datachannel", (event) => {
          try {
            hookChannel(
              (event as { channel?: Parameters<typeof hookChannel>[0] }).channel ??
                ({} as Parameters<typeof hookChannel>[0])
            );
          } catch {
            /* the identity lane is optional — never break Meet's handler */
          }
        });
      } catch {
        /* ditto */
      }
    };

    for (const name of ["RTCPeerConnection", "webkitRTCPeerConnection"]) {
      const original = root[name] as (new (...args: unknown[]) => unknown) | undefined;
      if (typeof original !== "function") continue;
      const wrapped = function (this: unknown, ...args: unknown[]): unknown {
        const pc = Reflect.construct(
          original,
          args,
          new.target || (wrapped as unknown as new (...a: unknown[]) => unknown)
        );
        hookPeerConnection(pc as Parameters<typeof hookPeerConnection>[0]);
        return pc;
      };
      wrapped.prototype = original.prototype;
      try {
        Object.setPrototypeOf(wrapped, original);
      } catch {
        /* statics stay reachable through the original */
      }
      try {
        root[name] = wrapped;
      } catch {
        /* one alias failing must not block the other */
      }
    }

    const originalFetch = root.fetch as typeof fetch | undefined;
    if (typeof originalFetch === "function") {
      const interceptingFetch = function (
        this: unknown,
        ...args: Parameters<typeof fetch>
      ): ReturnType<typeof fetch> {
        const result = originalFetch.apply(this, args);
        void Promise.resolve(result)
          .then((response) => {
            try {
              const resp = response as { url?: string; clone?: () => { text(): Promise<string> } };
              if (!resp || resp.url !== SYNC_URL || typeof resp.clone !== "function") return;
              void resp
                .clone()
                .text()
                .then((base64) => {
                  try {
                    const binary = atob(base64);
                    const bytes = new Uint8Array(binary.length);
                    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
                    readSyncResponse(bytes);
                    health.fetchRosters += 1;
                    scheduleEmit();
                  } catch {
                    health.fetchDecodeErrors += 1;
                    if (debugLimit > 0 && debugRaw.length < debugLimit) {
                      debugRaw.push("FETCHFAIL:" + base64.slice(0, 2048));
                    }
                    scheduleEmit();
                  }
                })
                .catch(() => {});
            } catch {
              /* observation only — Meet's response is already on its way */
            }
          })
          .catch(() => {});
        return result;
      };
      try {
        root.fetch = interceptingFetch as typeof fetch;
      } catch {
        /* fetch unhookable — the datachannel lane still works */
      }
    }

    const stop = (): void => {
      stopped = true;
      if (emitTimer !== null) clearTimeout(emitTimer);
      emitTimer = null;
    };
    root.__cfxMeetProtoIdentity = { stop };
    addEventListener("pagehide", () => stop(), { once: true });
  } catch {
    /* optional identity lane: a hook failure must leave Meet untouched */
  }
}

/** Exported for direct-invocation tests. */
export const setupMeetProtoIdentity = setupMeetProtoIdentityPage;

/** Exact source injected by Playwright, including the tsx keepNames shim. */
export function meetProtoIdentityInitScript(
  opts: MeetProtoIdentityPageOptions
): string {
  return `(() => {
  var __name = (fn) => fn;
  (${setupMeetProtoIdentityPage.toString()})(${JSON.stringify(opts)});
})();`;
}

/* ------------------------------- Node side ------------------------------- */

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function boundedString(value: unknown, max: number): string | null {
  return typeof value === "string" && value.length > 0 && value.length <= max
    ? value
    : null;
}

function counter(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= 0
    ? value
    : null;
}

/** Strictly copy the page-owned payload into a bounded trusted shape. */
export function parseMeetProtoIdentitySnapshot(
  value: unknown
): MeetProtoIdentitySnapshot | null {
  if (!isRecord(value) || value.version !== 1) return null;
  const documentEpoch = boundedString(value.documentEpoch, 128);
  const frameOrigin = boundedString(value.frameOrigin, 256);
  const seq = counter(value.seq);
  const observedAtMs =
    typeof value.observedAtMs === "number" && Number.isFinite(value.observedAtMs)
      ? value.observedAtMs
      : null;
  if (!documentEpoch || !/^[a-z0-9-]+$/i.test(documentEpoch)) return null;
  if (!frameOrigin || seq === null || observedAtMs === null) return null;
  if (!Array.isArray(value.audioStreams) || value.audioStreams.length > 4096) return null;
  if (!Array.isArray(value.users) || value.users.length > 4096) return null;
  const audioStreams: MeetProtoAudioStream[] = [];
  for (const entry of value.audioStreams) {
    if (!isRecord(entry)) return null;
    const streamId = boundedString(entry.streamId, 64);
    const deviceId = boundedString(entry.deviceId, 512);
    if (!streamId || !deviceId) return null;
    audioStreams.push({ streamId, deviceId });
  }
  const users: MeetProtoUser[] = [];
  for (const entry of value.users) {
    if (!isRecord(entry)) return null;
    const deviceId = boundedString(entry.deviceId, 512);
    const name = boundedString(entry.name, 512);
    if (!deviceId || !name) return null;
    users.push({ deviceId, name });
  }
  if (!isRecord(value.health)) return null;
  const datachannels = counter(value.health.datachannels);
  const channelMessages = counter(value.health.channelMessages);
  const collectionEvents = counter(value.health.collectionEvents);
  const fetchRosters = counter(value.health.fetchRosters);
  const channelDecodeErrors = counter(value.health.channelDecodeErrors);
  const fetchDecodeErrors = counter(value.health.fetchDecodeErrors);
  const channelLabels = boundedStringArray(value.health.channelLabels) ?? [];
  if (
    datachannels === null ||
    channelMessages === null ||
    collectionEvents === null ||
    fetchRosters === null ||
    channelDecodeErrors === null ||
    fetchDecodeErrors === null ||
    channelLabels === undefined
  ) {
    return null;
  }
  const debugRaw = boundedStringArray(value.debugRaw);
  const debugInflated = boundedStringArray(value.debugInflated);
  if (debugRaw === undefined || debugInflated === undefined) return null;
  return {
    version: 1,
    documentEpoch,
    frameOrigin,
    seq,
    observedAtMs,
    audioStreams,
    users,
    health: {
      datachannels,
      channelMessages,
      collectionEvents,
      fetchRosters,
      channelDecodeErrors,
      fetchDecodeErrors,
      channelLabels,
    },
    ...(debugRaw ? { debugRaw } : {}),
    ...(debugInflated ? { debugInflated } : {}),
  };
}

/** Absent → null; well-formed → the array; malformed → undefined (reject). */
function boundedStringArray(value: unknown): string[] | null | undefined {
  if (value === undefined) return null;
  if (!Array.isArray(value) || value.length > 8) return undefined;
  const out: string[] = [];
  for (const entry of value) {
    if (typeof entry !== "string" || entry.length > 400_000) return undefined;
    out.push(entry);
  }
  return out;
}

const MEET_ORIGIN = "https://meet.google.com";

/**
 * Register before the first Meet navigation, exactly like the CSRC capture
 * installer: invalid or non-Meet snapshots are ignored, installer failure
 * returns a no-op handle so every existing lane continues untouched.
 */
export async function installMeetProtoIdentity(
  page: Page,
  opts: InstallMeetProtoIdentityOptions = {}
): Promise<MeetProtoIdentityHandle> {
  const warn = opts.warn ?? console.warn;
  const subscribers = new Set<MeetProtoIdentitySubscriber>();
  if (opts.onSnapshot) subscribers.add(opts.onSnapshot);
  let accepting = true;
  const bindingName = BINDING_PREFIX + Math.random().toString(36).slice(2, 10);

  const subscribe = (subscriber: MeetProtoIdentitySubscriber): (() => void) => {
    subscribers.add(subscriber);
    return () => subscribers.delete(subscriber);
  };

  const noop: MeetProtoIdentityHandle = { subscribe, stop: async () => {} };

  try {
    await page.exposeBinding(bindingName, (source, payload: unknown): void => {
      if (!accepting) return;
      const snapshot = parseMeetProtoIdentitySnapshot(payload);
      if (!snapshot || snapshot.frameOrigin !== MEET_ORIGIN) return;
      const frameUrl = source.frame.url();
      if (!frameUrl.startsWith(MEET_ORIGIN + "/")) return;
      for (const subscriber of subscribers) {
        try {
          void subscriber(snapshot);
        } catch {
          /* a subscriber bug must not drop the snapshot for the others */
        }
      }
    });
    await page.addInitScript({
      content: meetProtoIdentityInitScript({
        bindingName,
        debounceMs: opts.debounceMs ?? DEFAULT_DEBOUNCE_MS,
        maxEntries: opts.maxEntries ?? DEFAULT_MAX_ENTRIES,
        ...(opts.debugRawSamples ? { debugRawSamples: opts.debugRawSamples } : {}),
      }),
    });
  } catch (error) {
    accepting = false;
    warn(
      `[proto-identity] install failed; identity lane disabled: ${
        error instanceof Error ? error.message : String(error)
      }`
    );
    return noop;
  }

  return {
    subscribe,
    stop: async () => {
      accepting = false;
      await Promise.all(
        page.frames().map((frame) =>
          frame
            .evaluate(() => {
              (
                globalThis as unknown as {
                  __cfxMeetProtoIdentity?: { stop(): void };
                }
              ).__cfxMeetProtoIdentity?.stop();
            })
            .catch(() => {})
        )
      );
    },
  };
}
