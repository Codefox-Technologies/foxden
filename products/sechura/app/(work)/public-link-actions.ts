"use server";

import { revalidatePath } from "next/cache";
import { ENTITY_KEY_RE } from "@/lib/config/keys";
import { redirect } from "next/navigation";
import { isDomainError } from "@/lib/core/errors";
import { z } from "zod/v3";
import { revokeFormLink, saveFormRedirectOrigins } from "@/lib/ui/forms";
import { requirePageActor } from "@/lib/auth/page";
import { withCommandTx, withReadSnapshot } from "@/lib/db/tx";
import {
  createPublicLink, revokePublicLink, setPublicLinksEnabled, shareState, updatePublicLink, type ShareLink, type ShareState,
} from "@/lib/public/links";
import { toUiError, type UiState } from "@/lib/ui/run";

/** lib/public/links.ts decides who may do what. */
const KEY = z.string().regex(/^[a-z][a-z0-9_]{0,62}$/);
/** A board key may be a template install's, `tpl.<namespace>.<key>`. */
const BOARD = z.string().regex(ENTITY_KEY_RE);
const BAD = { error: "That request wasn't understood." } as const;
const OPTIONS = z.object({
  board: BOARD, view: KEY, definitionHash: z.string().regex(/^[0-9a-f]{64}$/),
  expiresOn: z.union([z.string().regex(/^\d{4}-\d{2}-\d{2}$/), z.null()]).optional(),
  password: z.union([z.string().max(200), z.null()]).optional(),
  allowSearch: z.boolean().optional(),
  allowCsv: z.boolean().optional(),
  embedAny: z.boolean().optional(),
  embedOrigins: z.array(z.string().max(300)).max(10).optional(),
  // The link the dialog loaded, so a save from a stale dialog is refused (updates only).
  linkId: z.string().uuid().optional(), linkVersion: z.string().max(64).optional(),
});

async function attempt<T>(fn: () => Promise<T>): Promise<UiState<T>> {
  try { return { ok: true, data: await fn() }; } catch (e) { return toUiError(e); }
}

export async function shareStateAction(input: unknown): Promise<UiState<ShareState>> {
  const p = z.object({ board: BOARD, view: KEY }).safeParse(input);
  if (!p.success) return BAD;
  const actor = await requirePageActor();
  return attempt(() => withReadSnapshot((tx) => shareState(tx, actor, p.data)));
}

export async function createPublicLinkAction(input: unknown): Promise<UiState<ShareLink>> {
  const p = OPTIONS.safeParse(input);
  if (!p.success) return BAD;
  const actor = await requirePageActor();
  return attempt(() => withCommandTx((tx) => createPublicLink(tx, actor, p.data)));
}

export async function updatePublicLinkAction(input: unknown): Promise<UiState<ShareLink>> {
  const p = OPTIONS.safeParse(input);
  if (!p.success) return BAD;
  const actor = await requirePageActor();
  return attempt(() => withCommandTx((tx) => updatePublicLink(tx, actor, p.data)));
}

export async function revokePublicLinkAction(input: unknown): Promise<UiState<null>> {
  const p = z.object({ linkId: z.string().uuid() }).safeParse(input);
  if (!p.success) return BAD;
  const actor = await requirePageActor();
  const r = await attempt(() => withCommandTx((tx) => revokePublicLink(tx, actor, p.data)));
  revalidatePath("/settings/sharing");
  return r.ok ? { ok: true, data: null } : r as UiState<null>;
}

export async function setPublicLinksAction(form: FormData): Promise<void> {
  const actor = await requirePageActor("/settings/sharing");
  const on = form.get("enabled") === "on";
  let to = "/settings/sharing";
  try {
    const r = await withCommandTx((tx) => setPublicLinksEnabled(tx, actor, on));
    to += `?saved=${on ? "on" : `off&revoked=${r.revoked}`}`;
  } catch (e) {
    if (!isDomainError(e)) throw e;
    to = e.code === "reauth_required" ? "/reauth?next=/settings/sharing" : `${to}?error=${encodeURIComponent(toUiError(e).error ?? "")}`;
  }
  revalidatePath("/settings/sharing");
  redirect(to);
}

export async function revokePublicLinkFormAction(form: FormData): Promise<void> {
  const id = form.get("id");
  if (typeof id === "string") await revokePublicLinkAction({ linkId: id });
}

export async function manageFormLinksAction(form: FormData): Promise<{ error: string; reauth?: boolean } | void> {
  const page = "/settings/sharing";
  const actor = await requirePageActor(page);
  const id = form.get("id");
  let to = page;
  try {
    if (id !== null) {
      const key = z.string().uuid().safeParse(id);
      if (!key.success) return;
      await withCommandTx((tx) => revokeFormLink(tx, actor, { linkId: key.data }));
      to += "?saved=revoked";
    } else {
      const text = form.get("origins");
      if (typeof text !== "string") return;
      await withCommandTx((tx) => saveFormRedirectOrigins(tx, actor, text.split(/[\s,]+/).filter(Boolean)));
      to += "?saved=sites";
    }
  } catch (e) {
    if (!isDomainError(e)) throw e;
    return { error: toUiError(e).error ?? "That didn't work. Please try again.", reauth: e.code === "reauth_required" };
  }
  revalidatePath(page);
  redirect(to);
}
