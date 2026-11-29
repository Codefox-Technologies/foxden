/**
 * `link_space_to_record` (build phase release 2; lib/spaces/link.ts): an admin links a space that already exists to
 * the record its type links to (a Fennec company for Clients), or unlinks it, as the space's settings do. One space
 * per record and type; a record another space holds is refused, naming that space where the admin can read it.
 */
import { setSpaceRecord } from "@/lib/spaces/link";
import { ADMIN_ONLY, findSpace, json, KEY_REFUSED, KEY_REUSED, keyDescription, keyOf, NOT_FOUND_SPACE, oncePerKey, refuse, refuseThrown, str, viewerOf, WRITE, type Tool } from "./answer";
import { spaceTypeFields } from "./space-types";

export const linkSpaceToRecordTool: Tool = {
  def: {
    name: "link_space_to_record",
    title: "Link a space to its record",
    description:
      "For a manager: links an existing space to the record its type links to (list_space_types' link, such as a Fennec company for Clients), or with null unlinks it, as the space's settings do. " +
      "One space per record: a record another space holds is refused, naming that space. Answers the space with its linked_record, as list_spaces does.",
    inputSchema: {
      type: "object",
      properties: {
        space: { type: "string", description: "The space's id or slug (list_spaces)." },
        linked_record_id: { type: ["string", "null"], description: "The record's id (a Fennec company's cmp_...), or null to unlink." },
        idempotency_key: { type: "string", description: keyDescription },
      },
      required: ["space", "linked_record_id", "idempotency_key"],
      additionalProperties: false,
    },
    annotations: WRITE,
  },
  handler: async (ctx, args) => {
    const key = keyOf(args);
    if (!key) return KEY_REFUSED();
    if (ctx.user.role !== "admin") return ADMIN_ONLY("Only a manager links a space to a record.");
    if (args.linked_record_id !== null && typeof args.linked_record_id !== "string") return refuse("invalid-argument", "linked_record_id is the record's id, or null to unlink.");
    const space = await findSpace(ctx, str(args.space));
    if (!space) return NOT_FOUND_SPACE();
    const viewer = viewerOf(ctx);
    const record = args.linked_record_id === null ? null : str(args.linked_record_id) || null;
    try {
      const done = await oncePerKey(viewer, key, space.id, ["link_space_to_record", space.id, record], (tx) => setSpaceRecord(tx, viewer, space.id, record));
      if (!done.ok) return KEY_REUSED();
      const now = (await findSpace(ctx, space.id))!;
      return json({ space: { id: now.id, slug: now.slug, name: now.name, ...spaceTypeFields(now) }, replayed: done.replayed });
    } catch (e) {
      return refuseThrown(e, "Could not link the space.");
    }
  },
};
