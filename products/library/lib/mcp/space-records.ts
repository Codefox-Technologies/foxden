/**
 * Finding a space by the record it stands for (build phase release 2, item 3): `list_spaces`' `linked_record` filter,
 * and the type `create_space` takes when it is given a record and no type. Generic over the record kinds a type may
 * link to (lib/spaces/types.ts `SPACE_LINK_TARGETS`), so a client's space is found by its Fennec company, not by its
 * name or by the older word "client". `kind: "client"` keeps working; nothing needs it.
 */
import { SUITE_RECORD_TYPES } from "@codefox/shared/contracts/suite-graph.ts";
import type { McpToolResult } from "@codefox/shared/mcp/server.ts";
import type { DbOrTx } from "@/lib/db/client";
import type { SpaceView } from "@/lib/spaces/access";
import { listSpaceTypes, SPACE_LINK_TARGETS, type SpaceType } from "@/lib/spaces/types";
import { refuse, str } from "./answer";

export const LINKED_RECORD_PARAM = {
  type: "object",
  description: 'Only the spaces linked to this record, by any of app, type and id (as linked_record reads), such as { "app": "fennec", "type": "company", "id": "cmp_..." }.',
  properties: {
    app: { type: "string", description: 'The product, such as "fennec".' },
    type: { type: "string", description: 'The kind of record, such as "company" or "deal".' },
    id: { type: "string", description: "The record's id." },
  },
  additionalProperties: false,
} as const;

/** `list_spaces`' filter as a test on each space, or a refusal sentence. */
export function linkedRecordFilter(raw: unknown): ((s: SpaceView) => boolean) | string {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return "linked_record is { app, type, id }, any of them.";
  const want = raw as Record<string, unknown>;
  for (const k of ["app", "type", "id"]) if (want[k] !== undefined && (typeof want[k] !== "string" || !want[k])) return `linked_record's ${k} is a string.`;
  const { app, type, id } = { app: str(want.app), type: str(want.type), id: str(want.id) };
  return (s) => !!s.type?.link && !!s.linkedRecordId && (!app || s.type.link.app === app) && (!type || s.type.link.recordType === type) && (!id || s.linkedRecordId === id);
}

/** The record kinds a record id has the shape of (a Fennec company's `cmp_...`), among those a type may link to. */
function kindsOfId(id: string): Array<(typeof SPACE_LINK_TARGETS)[number]> {
  return SPACE_LINK_TARGETS.filter((t) => (SUITE_RECORD_TYPES[t.app] as Record<string, { id: RegExp }>)[t.recordType]?.id.test(id));
}

/**
 * The one type for a new space linked to this record, when `create_space` names a record and no type: the type
 * linked to Fennec companies for `fennec_company_id`; for `linked_record_id`, the type linked to the kind of record
 * its id is shaped like, else the one type here that links to any record. Two candidates, or none, is refused with
 * the choices.
 */
export async function typeForRecord(db: DbOrTx, organisationId: string, by: { fennecCompanyId: string | null; linkedRecordId: string | null }): Promise<{ type: SpaceType } | { refused: McpToolResult }> {
  const linked = (await listSpaceTypes(db, organisationId)).filter((t) => t.link);
  const kinds = by.fennecCompanyId ? [{ app: "fennec", recordType: "company" }] : kindsOfId(by.linkedRecordId ?? "");
  const fits = kinds.length ? linked.filter((t) => kinds.some((k) => k.app === t.link!.app && k.recordType === t.link!.recordType)) : linked;
  if (fits.length === 1) return { type: fits[0]! };
  const choices = (fits.length ? fits : linked).map((t) => ({ type: t.key, link: `${t.link!.app}:${t.link!.recordType}` }));
  return {
    refused: refuse(
      "invalid-argument",
      fits.length
        ? `More than one space type here links to records: say which with type (${choices.map((c) => `${c.type} for a ${c.link}`).join(", ")}).`
        : choices.length
          ? `No space type here links to that kind of record. Send type: ${choices.map((c) => `${c.type} links to a ${c.link}`).join(", ")}.`
          : "No space type here links to a record, so the space cannot be linked to one. A manager can link a type to a kind of record (define_space_type's link); or send type without the record.",
      { choices },
    ),
  };
}
