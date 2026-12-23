/** `updatePost` checks the result, so every rule of a save still applies. */
export interface MediaItem {
  image_id: string;
  alt: string;
}

export type ImageOp =
  | { op: "move"; image_id: string; position: number }
  | { op: "set_alt"; image_id: string; alt: string }
  | { op: "remove"; image_id: string }
  | { op: "replace"; image_id: string; with_image_id: string; alt?: string };

export const IMAGE_OP_NAMES = ["move", "set_alt", "remove", "replace"] as const;
export const MAX_IMAGE_OPS = 20;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** All or nothing. */
export function applyImageOps(media: readonly MediaItem[], ops: unknown): { ok: true; media: MediaItem[] } | { ok: false; message: string } {
  if (!Array.isArray(ops) || ops.length < 1 || ops.length > MAX_IMAGE_OPS) return { ok: false, message: `Give image_ops as a list of 1 to ${MAX_IMAGE_OPS} operations: ${IMAGE_OP_NAMES.join(", ")}.` };
  const out = media.map((m) => ({ ...m }));
  for (const [i, raw] of ops.entries()) {
    const fail = (why: string) => ({ ok: false as const, message: `Image op ${i}${isObj(raw) && typeof raw.op === "string" ? ` (${raw.op})` : ""}: ${why} Nothing was changed.` });
    if (!isObj(raw) || !(IMAGE_OP_NAMES as readonly string[]).includes(String(raw.op))) return fail(`op is one of ${IMAGE_OP_NAMES.join(", ")}.`);
    const id = typeof raw.image_id === "string" ? raw.image_id : "";
    const at = out.findIndex((m) => m.image_id === id);
    if (at < 0) return fail(`image_id ${JSON.stringify(id)} is not a picture of this post. Its pictures: ${out.map((m) => m.image_id).join(", ") || "none"}.`);
    const allowed = { move: ["op", "image_id", "position"], set_alt: ["op", "image_id", "alt"], remove: ["op", "image_id"], replace: ["op", "image_id", "with_image_id", "alt"] }[String(raw.op) as ImageOp["op"]];
    const extra = Object.keys(raw).filter((k) => !allowed.includes(k));
    if (extra.length) return fail(`has no field ${extra.map((k) => JSON.stringify(k)).join(", ")}. Its fields: ${allowed.join(", ")}.`);
    if (raw.op === "move") {
      const to = raw.position;
      if (typeof to !== "number" || !Number.isInteger(to) || to < 1 || to > out.length) return fail(`position is a place from 1 to ${out.length}.`);
      const [item] = out.splice(at, 1);
      out.splice(to - 1, 0, item!);
    } else if (raw.op === "set_alt") {
      if (typeof raw.alt !== "string") return fail("alt is the words describing the picture.");
      out[at]!.alt = raw.alt;
    } else if (raw.op === "remove") out.splice(at, 1);
    else {
      const next = typeof raw.with_image_id === "string" ? raw.with_image_id : "";
      if (!next) return fail("with_image_id is the picture that takes its place (list_images).");
      if (raw.alt !== undefined && typeof raw.alt !== "string") return fail("alt is the words describing the new picture.");
      // The old words describe the old picture: the new one has none until it is described, and a post does not go without.
      out[at] = { image_id: next, alt: typeof raw.alt === "string" ? raw.alt : "" };
    }
  }
  return { ok: true, media: out };
}
