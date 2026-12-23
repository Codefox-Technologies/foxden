/**
 * Field 36 of Meet's CreateMeetingDevice answer, which other bot operators report as "detected as a bot" (0
 * for an ordinary browser). That is an inference, not a documented API, so it is logged and quoted in a
 * refusal, and nothing branches on it.
 * Observed with `page.on("response")`, never intercepted: a request sent again from Node has another TLS
 * fingerprint, which is itself a tell.
 */

/** No leading slash: the path has a package-qualified service name. */
const CREATE_DEVICE_PATH = "MeetingDeviceService/CreateMeetingDevice";

const FLAG_FIELD = 36;

/** A join is judged on the first; the cap stops the listener. */
const MAX_DECODES = 3;

const MAX_VARINT_BYTES = 10;

/** Arithmetic, not bit shifts, which wrap at 32 bits. Null past the buffer or ten bytes. */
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
 * An absent field reads as 0, as protobuf means it. A truncated message, an unknown wire type or a field that
 * is not a varint reads as null, never a guess.
 */
function protobufVarintField(bytes: Uint8Array, field: number): number | null {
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
      // A repeated scalar keeps its last value, as in a protobuf parser.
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

/** Null when unreadable. */
function decodeDeviceFlag(body: string): number | null {
  const text = body.replace(/\s+/g, "");
  if (!text || !/^[A-Za-z0-9+/_-]+={0,2}$/.test(text)) return null;
  return protobufVarintField(Buffer.from(text, "base64"), FLAG_FIELD);
}

export interface MeetDeviceSignal {
  status: number;
  /** Null when the body could not be decoded. */
  flag: number | null;
}

interface DeviceResponse {
  url(): string;
  status(): number;
  text(): Promise<string>;
}
export interface DevicePage {
  on(event: "response", listener: (response: DeviceResponse) => void): unknown;
  off(event: "response", listener: (response: DeviceResponse) => void): unknown;
}

/** Install it before the first navigation, or the call is already over. Never throws and never rejects. */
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
      // Nothing here may reach the join.
    }
  };
  page.on("response", listener);
  return { flag: () => last };
}
