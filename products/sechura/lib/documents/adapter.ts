import { sql } from "drizzle-orm";
import type { EffectAdapter, EffectOutcome } from "@/lib/automations/contract";
import { isDomainError } from "@/lib/core/errors";
import { one, withCommandTx, withReadSnapshot } from "@/lib/db/tx";
import { renderedView, RENDERED_SELECT } from "./read";
import { prepareRender, storeRender } from "./render";
import { renderer, RendererUnavailable } from "./renderer";

/**
 * A render takes up to 30 s, so this is a REMOTE adapter: `execute` holds no transaction and opens its own
 * short ones.
 * At least once at the call, ONE document per effect: the effect id is `rendered_document`'s unique key,
 * so a retry or a racing lease holder finds the first document.
 * The snapshot is gathered AS `ctx.actor`, so a revoked grant fails the action instead of rendering with
 * stale authority.
 */
export const renderDocumentAdapter: EffectAdapter<"render_document"> = {
  kinds: ["render_document"],
  guarantee: "at_least_once",
  async execute(ctx, action): Promise<EffectOutcome> {
    const recordId = ctx.subject.item?.kind === "record" ? ctx.subject.item.id : ctx.subject.recordId;
    if (!recordId) return { state: "failed", error: "render_document needs a record to render.", retryable: false };

    const existing = await withReadSnapshot((tx) => one<Record<string, unknown>>(tx, sql`${RENDERED_SELECT} WHERE d.effect_id = ${ctx.effectId}`));
    if (existing) return { state: "succeeded", remoteRef: existing.id as string, output: { document: renderedView(existing) } };

    try {
      const prepared = await withReadSnapshot((tx) => prepareRender(tx, ctx.actor, { recordId, templateId: action.template }));
      const out = await renderer().render(prepared.html, prepared.page);
      const doc = await withCommandTx((tx) => storeRender({ tx, actor: ctx.actor, cause: "automation", causeRef: `run:${ctx.runId}` }, prepared, out, ctx.effectId));
      return { state: "succeeded", remoteRef: doc.id, output: { document: doc } };
    } catch (e) {
      // Lost access, an archived record or template, the renderer's limits: permanent.
      if (isDomainError(e)) return { state: "failed", error: `${e.code}: ${e.message}`, retryable: false };
      if (e instanceof RendererUnavailable) return { state: "failed", error: e.message, retryable: true };
      throw e;
    }
  },
};
