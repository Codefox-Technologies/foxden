import { z } from "zod/v3";
import { validationError } from "@/lib/changesets/ops";
import type { SectionIO } from "./section-io";
import { WORKSPACE_SECTIONS } from "./sections";

/**
 * Every section is optional: an absent one never means "remove all of it". An unknown top-level key is
 * refused, so a typo, or a section from a newer build, is never silently dropped. Never holds an id or a
 * secret.
 */
export const WORKSPACE_FILE_FORMAT = "workspace.config.v1";

export interface WorkspaceSection<T = unknown> {
  /** Its top-level key: camelCase, unique, never `format`. */
  key: string;
  /** Named when the registry refuses it. */
  owner: string;
  schema: z.ZodType<T>;
  /** The core sections need none. */
  io?: SectionIO<T>;
}

export type WorkspaceFileV1 = { format: typeof WORKSPACE_FILE_FORMAT } & { [section: string]: unknown };

const SECTION_KEY = /^[a-z][A-Za-z0-9]{0,62}$/;

export function workspaceFileSchema(sections: readonly WorkspaceSection[] = WORKSPACE_SECTIONS) {
  const shape: Record<string, z.ZodTypeAny> = {};
  for (const s of sections) {
    if (!SECTION_KEY.test(s.key) || s.key === "format") throw new Error(`Workspace file section "${s.key}" (${s.owner}) needs a camelCase key other than "format".`);
    if (shape[s.key]) throw new Error(`Workspace file section "${s.key}" is registered twice (${s.owner}).`);
    shape[s.key] = s.schema.optional();
  }
  // `$schema` is an editor's pointer; read by nothing.
  return z.object({ $schema: z.string().max(500).optional(), format: z.literal(WORKSPACE_FILE_FORMAT), ...shape }).strict();
}

/** Refusals are `validation` with machine-readable issues, as change sets' are. */
export function parseWorkspaceFile(input: unknown, sections: readonly WorkspaceSection[] = WORKSPACE_SECTIONS): WorkspaceFileV1 {
  const format = input && typeof input === "object" && !Array.isArray(input) ? (input as Record<string, unknown>).format : undefined;
  if (format !== WORKSPACE_FILE_FORMAT) {
    throw validationError([{
      path: ["format"], code: "unsupported_format",
      message: `This isn't a ${WORKSPACE_FILE_FORMAT} file${typeof format === "string" ? ` (it says ${format.slice(0, 60)})` : ""}.`,
    }]);
  }
  const r = workspaceFileSchema(sections).safeParse(input);
  if (!r.success) {
    throw validationError(r.error.issues.map((i) => ({
      path: i.path,
      code: i.code === "unrecognized_keys" && i.path.length === 0 ? "unknown_section" : "schema",
      message: i.message,
    })));
  }
  return r.data as WorkspaceFileV1;
}
