"use server";

import { inviteClientContact } from "@/lib/clients/contacts";
import { boardClientContacts } from "@/lib/clients/lead";
import { z } from "zod/v3";
import { ENTITY_KEY_RE } from "@/lib/config/keys";
import { requirePageActor } from "@/lib/auth/page";
import type { UiState } from "@/lib/ui/run";
import { columnsPanel, confirmInPlace, configureInPlace, discardInPlace, undoInPlace, type ColumnsPanelContext, type InPlaceResult } from "@/lib/ui/configure";
import { withCommandTx, withReadSnapshot } from "@/lib/db/tx";
import { setBoardOwner } from "@/lib/core/schema/commands";
import { loadColumnPermissions } from "@/lib/ui/field-rules";
import type { ColumnPermissionState } from "@/lib/ui/column-permissions";
import { toUiError } from "@/lib/ui/run";
import { loadPortalSettings, previewPortal, type PortalPreview, type PortalSettingsView } from "@/lib/ui/portal-settings";

/**
 * Each action sends ONE change set: applied at once for the board's owner (or an admin on a shared board),
 * proposed for anyone else.
 */
const KEY = z.string().regex(/^[a-z][a-z0-9_]{0,62}$/);
/** A board key may be a template install's, `tpl.<namespace>.<key>`. */
const BOARD = z.string().regex(ENTITY_KEY_RE);
const ID = z.string().uuid();
const BAD = { error: "That request wasn't understood." } as const;

const VIEW_PATCH = z.object({
  columns: z.array(KEY).max(200).optional(),
  widths: z.record(KEY, z.number().int().min(60).max(800)).optional(),
  summaries: z.record(KEY, z.enum(["none", "sum", "avg", "min", "max", "count", "distribution", "span"])).optional(),
  groupBy: z.object({ field: KEY }).strict().nullable().optional(),
  colouring: z.array(z.object({ when: z.unknown(), colour: z.string().max(32), name: z.string().max(60).optional(), target: z.string().max(63).optional() }).strict()).max(10).optional(),
}).strict();

export async function configureBoardAction(input: unknown): Promise<UiState<InPlaceResult>> {
  const p = z.object({
    board: BOARD, summary: z.string().max(300).optional(),
    operations: z.array(z.record(z.string(), z.unknown())).max(200),
    view: z.object({ key: KEY, patch: VIEW_PATCH }).strict().optional(),
  }).strict().safeParse(input);
  if (!p.success) return BAD;
  return configureInPlace(await requirePageActor(), p.data);
}

export async function confirmConfigAction(input: unknown): Promise<UiState<InPlaceResult>> {
  const p = z.object({ proposalId: ID, version: z.number().int().positive(), hash: z.string().regex(/^[0-9a-f]{64}$/), acknowledgedBlockingMs: z.number().int().min(0).optional() }).strict().safeParse(input);
  if (!p.success) return BAD;
  return confirmInPlace(await requirePageActor(), p.data);
}

export async function discardConfigAction(input: unknown): Promise<UiState<null>> {
  const p = z.object({ proposalId: ID }).strict().safeParse(input);
  if (!p.success) return BAD;
  return discardInPlace(await requirePageActor(), p.data);
}

export async function undoConfigAction(input: unknown): Promise<UiState<InPlaceResult>> {
  const p = z.object({ revision: z.number().int().positive() }).strict().safeParse(input);
  if (!p.success) return BAD;
  return undoInPlace(await requirePageActor(), p.data);
}

/** Its owner may set this, or a manager when the board has none. */
export async function setBoardOwnerAction(input: unknown): Promise<UiState<null>> {
  const p = z.object({ boardId: ID, ownerId: ID }).strict().safeParse(input);
  if (!p.success) return BAD;
  const actor = await requirePageActor();
  try {
    await withCommandTx((tx) => setBoardOwner(tx, actor, p.data));
    return { ok: true, data: null };
  } catch (e) {
    return toUiError(e);
  }
}

export async function columnPermissionsAction(input: unknown): Promise<UiState<ColumnPermissionState>> {
  const p = z.object({ board: KEY, field: KEY }).strict().safeParse(input);
  if (!p.success) return BAD;
  const actor = await requirePageActor();
  try {
    return { ok: true, data: await withReadSnapshot((tx) => loadColumnPermissions(tx, actor, p.data.board, p.data.field)) };
  } catch (e) {
    return toUiError(e);
  }
}

export async function portalSettingsAction(input: unknown): Promise<UiState<PortalSettingsView>> {
  const p = z.object({ board: BOARD }).strict().safeParse(input);
  if (!p.success) return BAD;
  const actor = await requirePageActor();
  try {
    return { ok: true, data: await withReadSnapshot((tx) => loadPortalSettings(tx, actor, p.data.board)) };
  } catch (e) {
    return toUiError(e);
  }
}

/** Narrowed to what this person can see. */
export async function portalPreviewAction(input: unknown): Promise<UiState<PortalPreview>> {
  const p = z.object({ board: BOARD, account: ID }).strict().safeParse(input);
  if (!p.success) return BAD;
  const actor = await requirePageActor();
  try {
    return { ok: true, data: await previewPortal(actor, p.data.board, p.data.account) };
  } catch (e) {
    return toUiError(e);
  }
}

export async function boardClientContactsAction(input: unknown): Promise<UiState<Array<{ id: string; name: string; active: boolean }>>> {
  const p = z.object({ board: BOARD }).strict().safeParse(input);
  if (!p.success) return BAD;
  const actor = await requirePageActor();
  try {
    return { ok: true, data: await withReadSnapshot((tx) => boardClientContacts(tx, actor, p.data.board)) };
  } catch (e) {
    return toUiError(e);
  }
}

/** Sent to the address on file. */
export async function inviteBoardClientContactAction(input: unknown): Promise<UiState<true>> {
  const p = z.object({ contact: ID }).strict().safeParse(input);
  if (!p.success) return BAD;
  const actor = await requirePageActor();
  try {
    await inviteClientContact(actor, { principalId: p.data.contact });
    return { ok: true, data: true };
  } catch (e) {
    return toUiError(e);
  }
}

export async function columnsPanelAction(input: unknown): Promise<UiState<ColumnsPanelContext>> {
  const p = z.object({ board: BOARD }).strict().safeParse(input);
  if (!p.success) return BAD;
  return columnsPanel(await requirePageActor(), p.data.board);
}
