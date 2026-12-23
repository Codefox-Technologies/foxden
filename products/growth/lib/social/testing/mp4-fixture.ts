/**
 * Only the boxes Growth reads are filled; no frame in them plays. The index comes first ("fast start") or last, as a
 * phone or an editor writes them.
 */

const be32 = (n: number) => new Uint8Array([(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]);
const be16 = (n: number) => new Uint8Array([(n >>> 8) & 255, n & 255]);
const ascii = (s: string) => new TextEncoder().encode(s);
const zeros = (n: number) => new Uint8Array(n);

function join(parts: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

export function box(type: string, ...parts: Uint8Array[]): Uint8Array {
  const body = join(parts);
  return join([be32(body.length + 8), ascii(type), body]);
}
const full = (type: string, ...parts: Uint8Array[]) => box(type, zeros(4), ...parts);

/** 16.16 fixed point. */
const fixed = (n: number) => be32(Math.round(n * 65536) >>> 0);
const IDENTITY = join([fixed(1), be32(0), be32(0), be32(0), fixed(1), be32(0), be32(0), be32(0), be32(0x40000000)]);
/** A quarter turn, as a phone writes a video held upright. */
const TURNED = join([be32(0), fixed(1), be32(0), fixed(-1), be32(0), be32(0), be32(0), be32(0), be32(0x40000000)]);

interface TrakShape {
  width: number;
  height: number;
  turned: boolean;
  seconds: number;
  fps: number;
  sttsCount?: number;
  trackSeconds?: number;
  noTkhdSize?: boolean;
  noEntrySize?: boolean;
  edits?: ReadonlyArray<{ seconds: number; mediaSeconds: number | null }>;
}

/**
 * `edts`/`elst`, version 0: each segment's length in the file's timescale (1,000), where it starts in the media
 * (90,000), or -1 for an empty one (a delayed start).
 */
const editList = (edits: NonNullable<TrakShape["edits"]>) =>
  box("edts", full("elst", be32(edits.length), ...edits.flatMap((e) => [be32(Math.round(e.seconds * 1000)), be32(e.mediaSeconds === null ? 0xffffffff : Math.round(e.mediaSeconds * 90_000)), be32(0x00010000)])));

function trak(kind: "vide" | "soun", codec: string, o: TrakShape): Uint8Array {
  const scale = kind === "vide" ? 90_000 : 48_000;
  const video = kind === "vide";
  const shown = video && !o.noTkhdSize;
  const tkhd = full("tkhd", be32(0), be32(0), be32(1), be32(0), be32(Math.round(o.seconds * 1000)), zeros(8), be16(0), be16(0), be16(kind === "soun" ? 0x0100 : 0), be16(0), o.turned ? TURNED : IDENTITY, fixed(shown ? o.width : 0), fixed(shown ? o.height : 0));
  const mdhd = full("mdhd", be32(0), be32(0), be32(scale), be32(Math.round((video ? (o.trackSeconds ?? o.seconds) : o.seconds) * scale)), be16(0x55c4), be16(0));
  const hdlr = full("hdlr", be32(0), ascii(kind), zeros(12), ascii(kind === "vide" ? "VideoHandler\0" : "SoundHandler\0"));
  // A visual sample entry names the coded size after 24 bytes of its own (ISO 14496-12, VisualSampleEntry).
  const entry = video ? box(codec, zeros(6), be16(1), zeros(16), be16(o.noEntrySize ? 0 : o.width), be16(o.noEntrySize ? 0 : o.height), zeros(50)) : box(codec, zeros(6), be16(1));
  const stsd = full("stsd", be32(1), entry);
  const frames = kind === "vide" ? Math.round(o.seconds * o.fps) : Math.round(o.seconds * 48_000 / 1024);
  const delta = kind === "vide" ? Math.round(scale / o.fps) : 1024;
  const stts = full("stts", be32(o.sttsCount ?? 1), be32(frames), be32(delta));
  return box("trak", tkhd, ...(video && o.edits ? [editList(o.edits)] : []), box("mdia", mdhd, hdlr, box("minf", box("stbl", stsd, stts))));
}

export interface Mp4Shape {
  seconds?: number;
  width?: number;
  height?: number;
  fps?: number;
  video?: string | null;
  audio?: string | null;
  moovLast?: boolean;
  turned?: boolean;
  mediaBytes?: number;
  brand?: string;
  videoTracks?: number;
  /** As a hostile file adds them. */
  inMoov?: Uint8Array[];
  /** Whatever it holds. */
  sttsCount?: number;
  trackSeconds?: number;
  /** Its sample entry still says it, unless `noEntrySize`. */
  noTkhdSize?: boolean;
  noEntrySize?: boolean;
  /** Cut to its version and flags. */
  mvhdCut?: boolean;
  /** A delayed start (an empty segment) or a trim, as an editor writes without re-encoding. */
  edits?: ReadonlyArray<{ seconds: number; mediaSeconds: number | null }>;
}

export function makeMp4(shape: Mp4Shape = {}): Uint8Array {
  const o: TrakShape = { seconds: shape.seconds ?? 48, width: shape.width ?? 1080, height: shape.height ?? 1920, fps: shape.fps ?? 30, turned: shape.turned ?? false, sttsCount: shape.sttsCount, trackSeconds: shape.trackSeconds, noTkhdSize: shape.noTkhdSize, noEntrySize: shape.noEntrySize, edits: shape.edits };
  const ftyp = box("ftyp", ascii(shape.brand ?? "isom"), be32(512), ascii("isomiso2avc1mp41"));
  const mvhd = shape.mvhdCut ? full("mvhd") : full("mvhd", be32(0), be32(0), be32(1000), be32(Math.round(o.seconds * 1000)), fixed(1), be16(0x0100), zeros(10), IDENTITY, zeros(24), be32(3));
  const videos = shape.video === null ? [] : Array.from({ length: shape.videoTracks ?? 1 }, () => trak("vide", shape.video ?? "avc1", o));
  const tracks = [...videos, ...(shape.audio === null ? [] : [trak("soun", shape.audio ?? "mp4a", o)])];
  const moov = box("moov", mvhd, ...tracks, ...(shape.inMoov ?? []));
  const filler = new Uint8Array(shape.mediaBytes ?? 4096);
  for (let i = 0; i < filler.length; i++) filler[i] = (i * 31 + 7) & 255;
  const mdat = box("mdat", filler);
  return shape.moovLast ? join([ftyp, mdat, moov]) : join([ftyp, moov, mdat]);
}

export const readerOf = (bytes: Uint8Array) => async (offset: number, length: number) => bytes.subarray(offset, Math.min(bytes.length, offset + length));
