/**
 * Read without decoding a frame: there is no FFmpeg on the box. The index (`moov`) is read wherever it sits, and the
 * media's bytes are never read.
 */

/** Fewer only at the file's end. */
export type ReadAt = (offset: number, length: number) => Promise<Uint8Array>;

export interface Mp4Facts {
  durationMs: number;
  /** As shown: a phone video turned by its track's matrix is counted upright. */
  width: number;
  height: number;
  frameRate: number | null;
  /** As its sample entry names it: `avc1`, `hvc1`, ... */
  videoCodec: string;
  /** Null when it has none. */
  audioCodec: string | null;
  /** The index comes before the media, so a player starts before the whole file arrives. */
  faststart: boolean;
}

export type Mp4Read = { ok: true; facts: Mp4Facts } | { ok: false; why: string };

/** H.264, and HEVC (H.265), which the networks take or re-encode. */
export const PLAYED_CODECS = ["avc1", "avc3", "hvc1", "hev1"] as const;
const CODEC_NAMES: Record<string, string> = { avc1: "H.264", avc3: "H.264", hvc1: "HEVC (H.265)", hev1: "HEVC (H.265)", av01: "AV1", vp09: "VP9", vp08: "VP8", mp4v: "MPEG-4 Part 2", mjpa: "Motion JPEG", "ap4h": "ProRes", apch: "ProRes", apcn: "ProRes", apcs: "ProRes", apco: "ProRes" };
export const codecName = (c: string): string => CODEC_NAMES[c] ?? c;

export const MP4_REFUSED = {
  notMp4: "This is not an MP4 file. Export the video as MP4 (H.264) and upload it again.",
  quicktime: "This is a QuickTime (MOV) file. Export it as MP4 (H.264) and upload it again.",
  cut: "The file is cut short: it ends before the video does. Upload it again.",
  noIndex: "The file has no index of its frames, so no network can play it. Export it again as MP4 (H.264).",
  bigIndex: "The video's index is too large to read. Export it again as MP4 (H.264).",
  damaged: "The video's index is damaged, so no network can play it. Export it again as MP4 (H.264).",
  noVideo: "The file has no video in it, only sound. Choose a video.",
  short: "The video is shorter than a second. Choose a longer one.",
  noSize: "The file does not say how large its picture is, so no network can place it. Export it again as MP4 (H.264).",
  lengths: (file: number, track: number) => `The file says the video is ${lengthWords(file)} long, and its video track runs ${lengthWords(track)}. Export it again as MP4 (H.264).`,
  codec: (c: string) => `This video uses ${codecName(c)}. Export it as H.264 (MP4) and upload it again.`,
} as const;

/**
 * What a file sent to stall the server meets: a bounded read, a bounded walk, nothing built per box, and a box whose
 * size runs past the one it sits in ends the read.
 */
const MAX_MOOV = 16 * 1024 * 1024;
const MAX_TOP_BOXES = 256;
const MAX_CHILDREN = 4096;
const MAX_TRACKS = 16;
/** Past a day the file's figures are not a video's. */
const MAX_DURATION_MS = 86_400_000;
/** Past it the frame table is not a video's. */
const MAX_FRAME_RATE = 1000;

const u32 = (b: Uint8Array, at: number) => ((b[at]! << 24) >>> 0) + (b[at + 1]! << 16) + (b[at + 2]! << 8) + b[at + 3]!;
const i32 = (b: Uint8Array, at: number) => u32(b, at) | 0;
const u64 = (b: Uint8Array, at: number) => u32(b, at) * 2 ** 32 + u32(b, at + 4);
const fourcc = (b: Uint8Array, at: number) => String.fromCharCode(b[at]!, b[at + 1]!, b[at + 2]!, b[at + 3]!);

interface Box {
  type: string;
  start: number;
  end: number;
}

class Refused extends Error {
  constructor(readonly why: string) {
    super(why);
  }
}

function* children(b: Uint8Array, from: number, to: number): Generator<Box> {
  let at = from;
  for (let n = 0; at + 8 <= to; n++) {
    if (n >= MAX_CHILDREN) throw new Refused(MP4_REFUSED.bigIndex);
    let size = u32(b, at);
    const type = fourcc(b, at + 4);
    let head = 8;
    if (size === 1) {
      if (at + 16 > to) throw new Refused(MP4_REFUSED.damaged);
      size = u64(b, at + 8);
      head = 16;
    } else if (size === 0) size = to - at;
    if (size < head || at + size > to) throw new Refused(MP4_REFUSED.damaged);
    yield { type, start: at + head, end: at + size };
    at += size;
  }
}

function child(b: Uint8Array, box: Box, type: string): Box | null {
  for (const c of children(b, box.start, box.end)) if (c.type === type) return c;
  return null;
}

/** Lets the server answer others between one track's walk and the next. */
const breathe = () => new Promise<void>((resolve) => setImmediate(resolve));

interface Track {
  kind: string;
  width: number;
  height: number;
  turned: boolean;
  codec: string | null;
  frameRate: number | null;
  /** Its media header's, or its frame table's sum; null when it says none. */
  durationMs: number | null;
  /**
   * From its edit list: a delayed start adds to the media's length, a trim made without re-encoding plays less of it.
   * Null without an edit list.
   */
  playedMs: number | null;
}

/** In the file's own timescale, as milliseconds; null when there is none. */
function editedMs(b: Uint8Array, trak: Box, movieScale: number): number | null {
  const edts = child(b, trak, "edts");
  const elst = edts ? child(b, edts, "elst") : null;
  if (!elst || movieScale <= 0) return null;
  need(elst, 8);
  const entry = b[elst.start] === 1 ? 20 : 12;
  const count = u32(b, elst.start + 4);
  let total = 0;
  for (let i = 0; i < count && elst.start + 8 + (i + 1) * entry <= elst.end; i++) {
    const at = elst.start + 8 + i * entry;
    total += entry === 20 ? u64(b, at) : u32(b, at);
  }
  return total > 0 ? Math.round((total / movieScale) * 1000) : null;
}

/** A cut box is damaged, never a NaN. */
function need(box: Box, bytes: number): void {
  if (box.start + bytes > box.end) throw new Refused(MP4_REFUSED.damaged);
}

function track(b: Uint8Array, trak: Box, movieScale: number): Track {
  const tkhd = child(b, trak, "tkhd");
  let width = 0;
  let height = 0;
  let turned = false;
  if (tkhd) {
    const v = b[tkhd.start]!;
    const matrix = tkhd.start + (v === 1 ? 52 : 40);
    const sizeAt = tkhd.start + (v === 1 ? 88 : 76);
    if (sizeAt + 8 <= tkhd.end) {
      width = Math.round(u32(b, sizeAt) / 65536);
      height = Math.round(u32(b, sizeAt + 4) / 65536);
      // A quarter turn either way: the matrix's a and d are 0, b and c are plus or minus one.
      const a = i32(b, matrix);
      const bb = i32(b, matrix + 4);
      turned = a === 0 && Math.abs(bb) === 65536;
    }
  }
  const mdia = child(b, trak, "mdia");
  const hdlr = mdia ? child(b, mdia, "hdlr") : null;
  const kind = hdlr && hdlr.start + 12 <= hdlr.end ? fourcc(b, hdlr.start + 8) : "";
  const mdhd = mdia ? child(b, mdia, "mdhd") : null;
  let scale = 0;
  let mediaTicks: number | null = null;
  if (mdhd) {
    const v1 = b[mdhd.start] === 1;
    need(mdhd, v1 ? 32 : 20);
    scale = u32(b, mdhd.start + (v1 ? 20 : 12));
    const d = v1 ? u64(b, mdhd.start + 24) : u32(b, mdhd.start + 16);
    // All ones is "not known".
    mediaTicks = d === 0 || d === (v1 ? 2 ** 64 - 1 : 0xffffffff) ? null : d;
  }
  const minf = mdia ? child(b, mdia, "minf") : null;
  const stbl = minf ? child(b, minf, "stbl") : null;
  const stsd = stbl ? child(b, stbl, "stsd") : null;
  const codec = stsd && stsd.start + 16 <= stsd.end && u32(b, stsd.start + 4) > 0 ? fourcc(b, stsd.start + 12) : null;
  // A track header with no size: the sample entry's own (width and height 24 bytes into its content), turned by the
  // track's matrix as the header's would be.
  if (kind === "vide" && stsd && codec && (!width || !height) && stsd.start + 44 <= stsd.end) {
    width = (b[stsd.start + 40]! << 8) + b[stsd.start + 41]!;
    height = (b[stsd.start + 42]! << 8) + b[stsd.start + 43]!;
  }
  let frameRate: number | null = null;
  const stts = stbl ? child(b, stbl, "stts") : null;
  if (stts && scale > 0) {
    const n = u32(b, stts.start + 4);
    let samples = 0;
    let ticks = 0;
    for (let i = 0; i < n && stts.start + 8 + i * 8 + 8 <= stts.end; i++) {
      const count = u32(b, stts.start + 8 + i * 8);
      samples += count;
      ticks += count * u32(b, stts.start + 12 + i * 8);
    }
    if (samples > 0 && ticks > 0) {
      frameRate = Math.round((samples / (ticks / scale)) * 1000) / 1000;
      mediaTicks ??= ticks;
    }
  }
  const durationMs = mediaTicks !== null && scale > 0 ? Math.round((mediaTicks / scale) * 1000) : null;
  return { kind, width, height, turned, codec, frameRate, durationMs, playedMs: editedMs(b, trak, movieScale) };
}

export async function readMp4(size: number, readAt: ReadAt): Promise<Mp4Read> {
  try {
    return await readWhole(size, readAt);
  } catch (e) {
    if (e instanceof Refused) return { ok: false, why: e.why };
    throw e;
  }
}

async function readWhole(size: number, readAt: ReadAt): Promise<Mp4Read> {
  const first = await readAt(0, 16);
  if (first.length < 8 || fourcc(first, 4) !== "ftyp") return { ok: false, why: MP4_REFUSED.notMp4 };
  if (first.length >= 12 && fourcc(first, 8) === "qt  ") return { ok: false, why: MP4_REFUSED.quicktime };
  let at = 0;
  let moov: { offset: number; size: number; head: number } | null = null;
  let mdatAt: number | null = null;
  for (let n = 0; at < size && n < MAX_TOP_BOXES; n++) {
    const h = await readAt(at, 16);
    if (h.length < 8) return { ok: false, why: MP4_REFUSED.cut };
    let boxSize = u32(h, 0);
    let head = 8;
    if (boxSize === 1) {
      if (h.length < 16) return { ok: false, why: MP4_REFUSED.cut };
      boxSize = u64(h, 8);
      head = 16;
    } else if (boxSize === 0) boxSize = size - at;
    if (boxSize < head) return { ok: false, why: MP4_REFUSED.cut };
    const type = fourcc(h, 4);
    if (at + boxSize > size) return { ok: false, why: MP4_REFUSED.cut };
    if (type === "moov") moov = { offset: at, size: boxSize, head };
    if (type === "mdat" && mdatAt === null) mdatAt = at;
    at += boxSize;
  }
  if (!moov) return { ok: false, why: MP4_REFUSED.noIndex };
  if (moov.size > MAX_MOOV) return { ok: false, why: MP4_REFUSED.bigIndex };
  const b = await readAt(moov.offset, moov.size);
  if (b.length < moov.size) return { ok: false, why: MP4_REFUSED.cut };
  const top: Box = { type: "moov", start: moov.head, end: moov.size };
  const mvhd = child(b, top, "mvhd");
  let movieMs = 0;
  let movieScale = 0;
  if (mvhd) {
    const v = b[mvhd.start]!;
    need(mvhd, v === 1 ? 32 : 20);
    movieScale = u32(b, mvhd.start + (v === 1 ? 20 : 12));
    const duration = v === 1 ? u64(b, mvhd.start + 24) : u32(b, mvhd.start + 16);
    if (movieScale > 0) movieMs = Math.round((duration / movieScale) * 1000);
  }
  const tracks: Track[] = [];
  for (const c of children(b, top.start, top.end)) {
    if (c.type !== "trak") continue;
    if (tracks.length >= MAX_TRACKS) throw new Refused(MP4_REFUSED.bigIndex);
    tracks.push(track(b, c, movieScale));
    await breathe();
  }
  const video = tracks.find((t) => t.kind === "vide");
  if (!video || !video.codec) return { ok: false, why: MP4_REFUSED.noVideo };
  if (!(PLAYED_CODECS as readonly string[]).includes(video.codec)) return { ok: false, why: MP4_REFUSED.codec(video.codec) };
  // The video track's own: the file's header alone could say 0:20 of a track that runs 4:00. The two must agree within
  // a second, else the file is damaged.
  const trackMs = video.playedMs ?? video.durationMs;
  const durationMs = trackMs ?? movieMs;
  if ([durationMs, movieMs].some((ms) => !Number.isFinite(ms) || ms > MAX_DURATION_MS)) return { ok: false, why: MP4_REFUSED.damaged };
  if (trackMs !== null && movieMs > 0 && Math.abs(trackMs - movieMs) > 1000) return { ok: false, why: MP4_REFUSED.lengths(movieMs, trackMs) };
  if (video.frameRate !== null && !(video.frameRate > 0 && video.frameRate <= MAX_FRAME_RATE)) return { ok: false, why: MP4_REFUSED.damaged };
  if (durationMs < 1000) return { ok: false, why: MP4_REFUSED.short };
  if (!video.width || !video.height) return { ok: false, why: MP4_REFUSED.noSize };
  const audio = tracks.find((t) => t.kind === "soun" && t.codec);
  return {
    ok: true,
    facts: {
      durationMs,
      width: video.turned ? video.height : video.width,
      height: video.turned ? video.width : video.height,
      frameRate: video.frameRate,
      videoCodec: video.codec,
      audioCodec: audio?.codec ?? null,
      faststart: mdatAt === null || moov.offset < mdatAt,
    },
  };
}

export function lengthWords(ms: number): string {
  const s = Math.round(ms / 1000);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

/** Decimal, as the networks state their limits. */
export function sizeWords(bytes: number): string {
  if (bytes >= 1e9) return `${(Math.round(bytes / 1e8) / 10).toString()} GB`;
  if (bytes >= 1e6) return `${Math.round(bytes / 1e6)} MB`;
  return `${Math.max(1, Math.round(bytes / 1e3))} KB`;
}

export function shapeWords(width: number, height: number): string {
  const r = width / height;
  const known: Array<[number, string]> = [[9 / 16, "upright 9:16"], [4 / 5, "upright 4:5"], [3 / 4, "upright 3:4"], [1, "square"], [16 / 9, "16:9"], [4 / 3, "4:3"], [1.91, "1.91:1"], [21 / 9, "21:9"]];
  const near = known.find(([k]) => Math.abs(k - r) / k < 0.02);
  if (near) return near[1];
  return r < 1 ? `upright, ${width} by ${height}` : `${width} by ${height}`;
}
