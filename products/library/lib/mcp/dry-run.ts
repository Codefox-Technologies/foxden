/**
 * `save_page`'s `dry_run` (build phase release 2, item 9): the save run exactly as it would run, through the same
 * code, inside one transaction that is rolled back (`rolledBack`, lib/db/client.ts), so what it answers is what the
 * save would do and nothing is kept: no page, no version, no proposal, no audit row, no idempotency receipt, and no
 * NOTIFY, which travels with a commit. The answer is the outcome (`created`, `versioned`, `proposed`, `unchanged` or
 * `refused`, with the refusal the save would give) and a line diff from the version it is based on to the text sent.
 *
 * A doc's save only: a file's or an artifact's bytes would reach the file store, which a rollback does not take
 * back, so those (and a template copy) are refused here, saying so. `edit_page` (release 3) is not on this branch;
 * once it is, the same wrapper previews it.
 */
import { and, eq } from "drizzle-orm";
import type { McpToolResult } from "@codefox/shared/mcp/server.ts";
import { getDb, rolledBack } from "@/lib/db/client";
import { pages, versions } from "@/lib/db/schema";
import type { McpCtx } from "./auth";
import { json, refuse } from "./answer";
import { lineDiff, MAX_DIFF_BYTES } from "./diff";
import { storedText } from "./link-feedback";

const NOT_PREVIEWED = ["file_name", "content_base64", "upload_size", "html", "assets", "from_template"] as const;

const WRITTEN_NOTHING = "A dry run: nothing was written (no page, version, proposal or receipt). Send the same call without dry_run to save it.";

/** The text of a version of a page, inside the dry run's transaction; "" for none. */
async function textOf(organisationId: string, pageId: string, number: number | null): Promise<string> {
  if (number === null) return "";
  const [v] = await getDb().select({ markdown: versions.markdown }).from(versions).where(and(eq(versions.organisationId, organisationId), eq(versions.pageId, pageId), eq(versions.number, number)));
  return v?.markdown ?? "";
}

function diffOf(before: string, after: string) {
  if (Buffer.byteLength(before) > MAX_DIFF_BYTES || Buffer.byteLength(after) > MAX_DIFF_BYTES) return { diff: null, diff_left_out: "A side is over 2 MB of text, more than a diff reads." };
  const d = lineDiff(before, after);
  return d ? { diff: d } : { diff: null, diff_left_out: "The texts differ in too many places to diff." };
}

/** `save_page` with `dry_run: true`: `save` (the whole save, `made_from` and keys included) run and rolled back. */
export async function dryRunSave(ctx: McpCtx, args: Record<string, unknown>, save: (args: Record<string, unknown>) => Promise<McpToolResult>): Promise<McpToolResult> {
  const { dry_run: _, ...rest } = args;
  const other = NOT_PREVIEWED.filter((k) => rest[k] !== undefined);
  if (other.length || rest.kind === "file" || rest.kind === "artifact") {
    return refuse("invalid-argument", `A dry run previews a doc's save (markdown). A file, an artifact or a template copy (${other.join(", ") || `kind "${rest.kind}"`}) is not previewed: save it without dry_run.`);
  }
  const markdown = typeof rest.markdown === "string" ? rest.markdown : "";
  const org = ctx.user.organisationId;

  const run = await rolledBack(async () => {
    const result = await save(rest);
    const data = (result.structuredContent ?? {}) as Record<string, unknown>;
    // What the change is measured to: the text sent, or where link_mentions linked it (H18), the text the save keeps.
    const linked = Array.isArray((data.links as { linked?: unknown } | undefined)?.linked);
    const proposalId = typeof data.proposal_id === "string" ? data.proposal_id : null;
    const after = linked
      ? ((await storedText({ pageId: typeof data.page_id === "string" ? data.page_id : null, version: typeof data.version === "number" ? data.version : null, proposalId, proposedPage: data.page_id === null })) ?? markdown)
      : markdown;
    if (result.isError || typeof data.page_id !== "string") return { result, data, before: "", after };
    // What the change is measured from: the version it is based on (a proposal's too), or nothing for a new page.
    const base = typeof data.base_version === "number" ? data.base_version : typeof rest.base_version === "number" ? rest.base_version : null;
    return { result, data, before: await textOf(org, data.page_id, base), after };
  });
  const { result, data } = run;

  if (result.isError) {
    const { error, message, ...extra } = data;
    return json({ dry_run: true, outcome: "refused", refusal: { error, message, ...extra }, message: `The save would be refused (${String(error)}). ${WRITTEN_NOTHING}` });
  }
  const pageId = data.page_id as string;
  const said = typeof data.message === "string" && data.message ? `${data.message} ` : "";
  const common = {
    dry_run: true,
    ...(data.key ? { key: data.key } : {}),
    ...(data.made_from ? { made_from: data.made_from } : {}),
    ...(data.version_name ? { version_name: data.version_name } : {}),
    // H18: what the text would link, and what link_mentions would link in it.
    ...(data.links ? { links: data.links } : {}),
  };

  if (data.outcome === "unchanged") return json({ ...common, outcome: "unchanged", page_id: pageId, version: data.version, diff: null, message: `${said}${WRITTEN_NOTHING}` });
  if (data.outcome === "proposed") {
    // A new doc where the caller may only suggest is a proposed page (lib/mcp/proposed-page.ts): there is no page yet.
    if (data.page_id === null) {
      return json({ ...common, outcome: "proposed", page_id: null, base_version: null, changes: null, ...diffOf("", run.after), message: `It would be filed as a proposed page, "${String(data.title)}", for a person to accept; nothing is in the space until they do. ${WRITTEN_NOTHING}` });
    }
    const changes = Array.isArray(data.changes) ? data.changes.length : null;
    return json({ ...common, outcome: "proposed", page_id: pageId, base_version: data.base_version ?? null, changes, ...diffOf(run.before, run.after), message: `It would be filed as a proposal for a person to review; the page would not change. ${WRITTEN_NOTHING}` });
  }
  // Whether the page is there outside the rolled-back transaction: a page this save made is not.
  const [existing] = await getDb().select({ id: pages.id }).from(pages).where(and(eq(pages.organisationId, org), eq(pages.id, pageId)));
  const created = !existing;
  return json({
    ...common,
    outcome: created ? "created" : "versioned",
    page_id: created ? null : pageId,
    version: data.version,
    // People are editing it: the save would merge into their session, or clash with it for them to resolve.
    ...(data.outcome === "merged" || data.outcome === "clash" ? { into_live_edits: data.outcome } : {}),
    credential_flagged: data.credential_flagged === true,
    ...diffOf(run.before, run.after),
    message: `${created ? "It would make the page, with this as version 1." : `It would make version ${String(data.version)}.`} ${WRITTEN_NOTHING}`,
  });
}
