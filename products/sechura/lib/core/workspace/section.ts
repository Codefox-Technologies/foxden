import { z } from "zod/v3";
import type { ConfigOp } from "@/lib/changesets/ops";
import type { SectionIO } from "@/lib/config/section-io";
import type { WorkspaceSection } from "@/lib/config/workspace-file";
import { KEY_RE } from "@/lib/changesets/ops";
import { WEEKDAYS } from "./clock";
import { listFolders } from "./folders";
import { readWorkspaceSettings } from "./settings";

/**
 * An absent property says nothing. `folders`, when present, is the whole list (an import archives a folder
 * it doesn't name). A template package carries none of this: it never changes the clock or currency of the
 * workspace it is installed in.
 */
const folder = z.object({
  key: z.string().regex(KEY_RE, "invalid_key"), name: z.string().trim().min(1).max(200),
  position: z.number().int().min(-2_147_483_648).max(2_147_483_647).optional(), archived: z.literal(true).optional(),
}).strict();

export const WorkspaceSectionSchema = z.object({
  name: z.string().trim().min(1).max(200).optional(),
  timezone: z.string().min(1).max(64).optional(),
  weekStart: z.enum(WEEKDAYS).optional(),
  currency: z.string().regex(/^[A-Z]{3}$/).optional(),
  linkExpiryDays: z.number().int().min(1).max(366).optional(),
  folders: z.array(folder).max(500).superRefine((list, ctx) => {
    const seen = new Set<string>();
    list.forEach((f, i) => {
      if (seen.has(f.key)) ctx.addIssue({ code: z.ZodIssueCode.custom, path: [i, "key"], message: `Folder "${f.key}" appears twice.` });
      seen.add(f.key);
    });
  }).optional(),
}).strict();
export type WorkspaceSectionT = z.infer<typeof WorkspaceSectionSchema>;

const SETTINGS = ["name", "timezone", "weekStart", "currency", "linkExpiryDays"] as const;
/** Settings first with the folders they hold, before the boards that stand in them; archives last. */
const PHASE = { settings: 5, folder: 9, archive: 103 } as const;

const io: SectionIO<WorkspaceSectionT> = {
  kinds: ["workspaceSettings", "folder"],
  async read(tx, ws, ctx) {
    const s = await readWorkspaceSettings(tx, ws);
    const folders = await listFolders(tx, ws, { includeArchived: ctx.includeArchived });
    return {
      name: s.name, timezone: s.timezone, weekStart: s.weekStart, currency: s.currency, linkExpiryDays: s.linkExpiryDays,
      folders: folders.map((f) => ({ key: f.key, name: f.name, position: f.position, ...(f.archived ? { archived: true as const } : {}) })),
    };
  },
  entities(v) {
    const settings = Object.fromEntries(SETTINGS.filter((k) => v[k] !== undefined).map((k) => [k, v[k]]));
    return [
      ...(Object.keys(settings).length ? [{ kind: "workspaceSettings", path: "workspace", ref: { key: "workspace" }, props: settings }] : []),
      ...(v.folders ?? []).map((f) => ({
        kind: "folder", path: `folder:${f.key}`, ref: { key: f.key },
        props: { name: f.name, ...(f.position !== undefined ? { position: f.position } : {}), archived: f.archived ?? false },
      })),
    ];
  },
  plan(u) {
    if (u.kind === "workspaceSettings") {
      if (u.change === "set") return [{ op: { op: "update_workspace", set: { [u.prop!]: u.value } } as ConfigOp, phase: PHASE.settings }];
      if (u.change === "create") {
        const set = Object.fromEntries(SETTINGS.filter((k) => u.next.props[k] !== undefined).map((k) => [k, u.next.props[k]]));
        return Object.keys(set).length ? [{ op: { op: "update_workspace", set } as ConfigOp, phase: PHASE.settings }] : [];
      }
      return "A workspace's settings can't be archived or restored.";
    }
    const key = u.ref.key;
    switch (u.change) {
      case "create":
        return [
          { op: { op: "create_folder", key, name: u.next.props.name as string, position: u.next.props.position as number | undefined } as ConfigOp, phase: PHASE.folder },
          ...(u.next.props.archived ? [{ op: { op: "archive_folder", key } as ConfigOp, phase: PHASE.archive }] : []),
        ];
      case "set":
        if (u.prop !== "name" && u.prop !== "position") return `No operation changes a folder's ${u.prop}.`;
        return [{ op: { op: "update_folder", key, set: { [u.prop]: u.value } } as ConfigOp, phase: PHASE.folder }];
      case "archive":
        return [{ op: { op: "archive_folder", key } as ConfigOp, phase: PHASE.archive }];
      case "restore":
        return [
          { op: { op: "restore_folder", key } as ConfigOp, phase: PHASE.folder },
          ...(u.with && Object.keys(u.with).length ? [{ op: { op: "update_folder", key, set: u.with } as ConfigOp, phase: PHASE.folder }] : []),
        ];
    }
  },
};

export const WORKSPACE_SETTINGS_SECTION: WorkspaceSection<WorkspaceSectionT> = {
  key: "workspace", owner: "lane CFG-WORKSPACE (lib/core/workspace)", schema: WorkspaceSectionSchema, io,
};
