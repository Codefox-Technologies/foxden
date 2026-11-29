/**
 * Meet's own verdict on the bot's browser, read off the wire.
 *
 * When the green room loads, Meet's client registers the browser as a meeting
 * device with an RPC whose path ends in `MeetingDeviceService/CreateMeetingDevice`.
 * The answer is a protobuf message, sent as base64 text, and its field
 * 36 is a small integer that other meeting-bot operators report as Google's
 * "detected as a bot" flag: 0 for an ordinary browser, non-zero when Google
 * thinks it is automated. That meaning is a third-party inference, not a
 * documented API, so it is telemetry for an operator and never a decision: it
 * is logged on every join and quoted in a refusal, and nothing branches on it.
 *
 * Passive by construction. The response is observed with `page.on("response")`
 * and never intercepted: re-sending a request from Node (page.route plus
 * route.fetch) changes its TLS fingerprint, which is itself a tell. Written
 * from the wire format alone; no other project's source is copied here.
 */

/**
 * The RPC Meet's client calls to register the browser as a meeting device. No
 * leading slash: the service name is package-qualified in the path
 * (`google.rtc.meetings.v1.MeetingDeviceService`).
 */
export const CREATE_DEVICE_PATH = "MeetingDeviceService/CreateMeetingDevice";

/** The top-level response field that carries the flag. */
const FLAG_FIELD = 36;

/** Answers decoded per page. The first is the one a join is judged on; the cap
 * stops the listener once the join is long past. */
const MAX_DECODES = 3;

/** A varint is at most ten bytes on the wire. */
const MAX_VARINT_BYTES = 10;

/**
 * Read one base-128 varint at `offset`. Null when it runs off the end of the
 * buffer or past ten bytes. Arithmetic rather than bit shifts, which would
 * wrap at 32 bits.
 */
export function readVarint(
  bytes: Uint8Array,
  offset: number,
): { value: number; next: number } | null {
  let value = 0;
  for (let i = 0; i < MAX_VARINT_BYTES; i++) {
    if (offset + i >= bytes.length) return null;
    const b = bytes[offset + i];
    value += (b & 0x7f) * 2 ** (7 * i);
    if ((b & 0x80) === 0) return { value, next: offset + i + 1 };
  }
  return null;
}

/**
 * The value of a top-level varint field, walking the message without a schema.
 * A field that is absent reads as 0, which is what protobuf means by absent. A
 * truncated message, a group or an unknown wire type, or the field arriving as
 * anything but a varint reads as null: unreadable, never a guess.
 */
export function protobufVarintField(bytes: Uint8Array, field: number): number | null {
  let value = 0;
  let offset = 0;
  while (offset < bytes.length) {
    const key = readVarint(bytes, offset);
    if (!key) return null;
    offset = key.next;
    const fieldNumber = Math.floor(key.value / 8);
    const wireType = key.value % 8;
    if (fieldNumber === 0) return null;
    if (wireType === 0) {
      const v = readVarint(bytes, offset);
      if (!v) return null;
      // A repeated scalar keeps its last value, as a protobuf parser would.
      if (fieldNumber === field) value = v.value;
      offset = v.next;
      continue;
    }
    if (fieldNumber === field) return null;
    if (wireType === 1) offset += 8;
    else if (wireType === 5) offset += 4;
    else if (wireType === 2) {
      const len = readVarint(bytes, offset);
      if (!len) return null;
      offset = len.next + len.value;
    } else return null;
    if (offset > bytes.length) return null;
  }
  return value;
}

/** The flag in a CreateMeetingDevice response body, or null when unreadable. */
export function decodeDeviceFlag(body: string): number | null {
  const text = body.replace(/\s+/g, "");
  if (!text || !/^[A-Za-z0-9+/_-]+={0,2}$/.test(text)) return null;
  return protobufVarintField(Buffer.from(text, "base64"), FLAG_FIELD);
}

export interface MeetDeviceSignal {
  /** HTTP status of the CreateMeetingDevice response. */
  status: number;
  /** Field 36, or null when the body could not be read or decoded. */
  flag: number | null;
}

/** The two methods the watcher needs; a Playwright Page and Response fit them. */
export interface DeviceResponse {
  url(): string;
  status(): number;
  text(): Promise<string>;
}
export interface DevicePage {
  on(event: "response", listener: (response: DeviceResponse) => void): unknown;
  off(event: "response", listener: (response: DeviceResponse) => void): unknown;
}

/**
 * Watch `page` for CreateMeetingDevice answers and report each one. Install it
 * before the first navigation, or the call is already over. Never throws and
 * never rejects: a broken decode is a missing log line, not a failed join.
 * Stops listening after a few matches. `flag()` is the last readable flag, for
 * the refusal message.
 */
export function watchMeetDevice(
  page: DevicePage,
  onSignal: (signal: MeetDeviceSignal) => void,
): { flag(): number | null } {
  let decodes = 0;
  let last: number | null = null;
  const listener = (response: DeviceResponse): void => {
    try {
      if (!response.url().includes(CREATE_DEVICE_PATH)) return;
      if (++decodes >= MAX_DECODES) page.off("response", listener);
      const status = response.status();
      response
        .text()
        .then(
          (body) => {
            const flag = decodeDeviceFlag(body);
            if (flag !== null) last = flag;
            onSignal({ status, flag });
          },
          () => onSignal({ status, flag: null }),
        )
        .catch(() => {});
    } catch {
      // Telemetry only: nothing here may reach the join.
    }
  };
  page.on("response", listener);
  return { flag: () => last };
}
