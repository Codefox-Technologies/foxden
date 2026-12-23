import { sql } from "drizzle-orm";
import { z } from "zod/v3";
import type { ConfigOp } from "@/lib/changesets/ops";
import { ENTITY_KEY_RE, PLAIN_KEY_RE } from "@/lib/config/keys";
import type { SectionIO } from "@/lib/config/section-io";
import type { WorkspaceSection } from "@/lib/config/workspace-file";
import type { Id } from "@/lib/core/types";
import { rows } from "@/lib/db/tx";
import { CLIENT_ACTIONS } from "./client-actions";
import { keyedLayout, wholeLayout, type StoredLayout } from "./layout";
import { portalLayoutPatch } from "@/lib/changesets/ops";

/**
 * `exposure` names fields, stages and choices by key or label; null (or absent) exposes no record and
 * `{"all": []}` every one. The operations are machine-forbidden, so a file holding them is refused whole
 * on an API or agent connection, and no template upgrade applies one on its own; only `layout` may be
 * proposed by a machine, since it shows clients nothing new.
 * A board absent from a present section has its portal turned off. `requestForm` is planned after views,
 * `layout` last, once the fields it names are shown.
 */

type Entry = {
  board: string; enabled?: boolean; reference?: boolean; exposure?: unknown; fields?: string[];
  actions?: Array<(typeof CLIENT_ACTIONS)[number]>; requestForm?: string | null; layout?: StoredLayout | null;
};

const Entry = z.object({
  board: z.string().regex(ENTITY_KEY_RE, "invalid_key"),
  enabled: z.boolean().optional(),
  /** Its records have no account; a client reaches them only through a link. */
  reference: z.boolean().optional(),
  /** On account-invariant inputs; null (or absent) exposes no record. */
  exposure: z.unknown().optional(),
  fields: z.array(z.string().regex(PLAIN_KEY_RE, "invalid_key")).max(200).optional(),
  actions: z.array(z.enum(CLIENT_ACTIONS)).max(CLIENT_ACTIONS.length).optional(),
  /** By key; null or absent: none. */
  requestForm: z.string().regex(PLAIN_KEY_RE, "invalid_key").nullable().optional(),
  /** Fields by key; null or absent: the defaults. */
  layout: portalLayoutPatch.nullable().optional(),
}).strict();

const Section = z.array(Entry).superRefine((list, ctx) => {
  const seen = new Set<string>();
  list.forEach((e, i) => {
    if (seen.has(e.board)) ctx.addIssue({ code: z.ZodIssueCode.custom, path: [i, "board"], message: `Board "${e.board}" appears twice.` });
    seen.add(e.board);
  });
});

export type PortalSectionV1 = Entry[];

/**
 * Among lib/config/plan.ts's phases (boards 50, members 55, views 60). A board turning into a catalogue
 * does so after its settings (which clear the client actions a reference board can't have), and one
 * turning back before them.
 */
const PHASE = { referenceOff: 57, settings: 58, referenceOn: 59, requestForm: 61, layout: 62 } as const;

const io: SectionIO<Entry[]> = {
  kinds: ["boardPortal"],

  async read(tx, ws, ctx) {
    const r = await rows<{ board_id: Id; key: string; reference: boolean; enabled: boolean | null; exposure: unknown; fields: Id[] | null; actions: string[] | null; request_form: string | null; layout: StoredLayout | null }>(tx, sql`
      SELECT b.id AS board_id, b.key, b.is_reference AS reference, p.enabled, p.exposure, p.exposed_field_ids AS fields, p.client_actions AS actions,
             v.key AS request_form, p.layout
      FROM board b LEFT JOIN board_portal p ON p.board_id = b.id LEFT JOIN board_view v ON v.id = p.request_view_id
      WHERE b.workspace_id = ${ws} AND (p.board_id IS NOT NULL OR b.is_reference) AND (${ctx.includeArchived} OR b.archived_at IS NULL)
      ORDER BY b.key`);
    const fieldKeys = new Map((await rows<{ id: Id; key: string }>(tx, sql`
      SELECT id, key FROM field WHERE workspace_id = ${ws} AND archived_at IS NULL AND dropped_at IS NULL`)).map((f) => [f.id, f.key]));
    const out: Entry[] = [];
    for (const x of r) {
      const layout = keyedLayout(x.layout, (id) => fieldKeys.get(id));
      if (ctx.hiddenBoards.has(x.board_id)) continue;
      out.push({
        board: x.key, enabled: x.enabled ?? false, ...(x.reference ? { reference: true } : {}),
        exposure: x.exposure === null || x.exposure === undefined ? null : ctx.refs(x.exposure, `portal.${x.key}.exposure`),
        fields: ((ctx.refs(x.fields ?? [], `portal.${x.key}.fields`) as string[]) ?? []).sort(),
        actions: [...(x.actions ?? [])].sort() as Entry["actions"],
        ...(x.request_form ? { requestForm: x.request_form } : {}),
        ...(layout ? { layout } : {}),
      });
    }
    return out;
  },

  entities: (list) => list.map((e) => ({
    kind: "boardPortal", path: `boardPortal:${e.board}`, ref: { key: e.board },
    props: {
      enabled: e.enabled ?? false, reference: e.reference ?? false, exposure: e.exposure ?? null,
      fields: [...(e.fields ?? [])].sort(), actions: [...(e.actions ?? [])].sort(), requestForm: e.requestForm ?? null,
      layout: e.layout ?? null, archived: false,
    },
  })),

  plan(u) {
    const board = u.ref.key;
    const portal = (set: Record<string, unknown>): ConfigOp => ({ op: "set_board_portal", board, set }) as ConfigOp;
    const reference = (on: boolean) => ({ op: { op: "set_board_reference", board, reference: on } as ConfigOp, phase: on ? PHASE.referenceOn : PHASE.referenceOff });
    const p = u.next.props;
    const SETTINGS = ["enabled", "exposure", "fields", "actions"];
    const layout = (l: unknown) => ({ op: portal({ layout: l ? wholeLayout(l as StoredLayout) : null }), phase: PHASE.layout });
    switch (u.change) {
      case "create":
        return [
          { op: portal({ enabled: p.archived ? false : p.enabled, exposure: p.exposure, fields: p.fields, actions: p.actions }), phase: PHASE.settings },
          ...(p.reference ? [reference(true)] : []),
          ...(p.requestForm ? [{ op: portal({ requestForm: p.requestForm }), phase: PHASE.requestForm }] : []),
          ...(p.layout ? [layout(p.layout)] : []),
        ];
      case "set":
        if (u.prop === "reference") return [reference(u.value === true)];
        if (u.prop === "requestForm") return [{ op: portal({ requestForm: u.value ?? null }), phase: PHASE.requestForm }];
        if (u.prop === "layout") return [layout(u.value)];
        if (SETTINGS.includes(u.prop!)) return [{ op: portal({ [u.prop!]: u.value }), phase: PHASE.settings }];
        return `No operation changes a board portal's ${u.prop}.`;
      case "archive":
        return [{ op: portal({ enabled: false }), phase: 95 }];
      case "restore":
        return [
          { op: portal({ enabled: true, ...Object.fromEntries(Object.entries(u.with ?? {}).filter(([k]) => SETTINGS.includes(k))) }), phase: PHASE.settings },
          ...(u.with && "layout" in u.with ? [layout(u.with.layout)] : []),
        ];
    }
  },

  mapRefs: (list, f) => list.map((e) => ({ ...e, board: f("board", e.board, `portal.${e.board}`) })),
};

export const portalSection: WorkspaceSection<PortalSectionV1> = {
  key: "portal", owner: "lane PJ, read and planned by lane MT's io (lib/portal/section.ts)", schema: Section as z.ZodType<Entry[]>, io,
};
