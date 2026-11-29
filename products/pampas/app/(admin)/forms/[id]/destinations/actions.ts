"use server";

import { revalidatePath } from "next/cache";
import { requirePageUser } from "@/lib/auth/require-page-user";
import {
  createDestination,
  deleteDestination,
  replayDelivery,
  rotateWebhookSecret,
  sendTestDestination,
  setDestinationEnabled,
  updateDestination,
} from "@/lib/destinations/service";

// Thin "use server" wrappers over lib/destinations/service — auth, delegate,
// revalidate. The service returns shaped data only (ids, secrets shown once,
// { error } codes); destination rows never ride into the client tree.

function destinationsPath(formId: string): string {
  return `/forms/${formId}/destinations`;
}

export async function createDestinationAction(formId: string, input: unknown): Promise<{ id: string; secret?: string } | { error: string }> {
  const user = await requirePageUser(destinationsPath(formId));
  const result = await createDestination({ type: "user", id: user.id }, formId, input);
  if (!("error" in result)) revalidatePath(destinationsPath(formId));
  return result;
}

export async function updateDestinationAction(formId: string, destinationId: string, input: unknown): Promise<{ ok: true } | { error: string }> {
  const user = await requirePageUser(destinationsPath(formId));
  const result = await updateDestination({ type: "user", id: user.id }, formId, destinationId, input);
  if (!("error" in result)) revalidatePath(destinationsPath(formId));
  return result;
}

export async function rotateSecretAction(formId: string, destinationId: string): Promise<{ secret: string } | { error: string }> {
  const user = await requirePageUser(destinationsPath(formId));
  const result = await rotateWebhookSecret(user, formId, destinationId);
  if (!("error" in result)) revalidatePath(destinationsPath(formId));
  return result;
}

export async function setEnabledAction(formId: string, destinationId: string, enabled: boolean): Promise<{ ok: true; requeued: number } | { error: string }> {
  const user = await requirePageUser(destinationsPath(formId));
  const result = await setDestinationEnabled({ type: "user", id: user.id }, formId, destinationId, enabled);
  if (!("error" in result)) revalidatePath(destinationsPath(formId));
  return result;
}

export async function deleteDestinationAction(formId: string, destinationId: string): Promise<{ ok: true } | { error: string }> {
  const user = await requirePageUser(destinationsPath(formId));
  const result = await deleteDestination({ type: "user", id: user.id }, formId, destinationId);
  if (!("error" in result)) revalidatePath(destinationsPath(formId));
  return result;
}

export async function replayDeliveryAction(formId: string, deliveryId: string): Promise<{ deliveryId: string } | { error: string }> {
  const user = await requirePageUser(destinationsPath(formId));
  const result = await replayDelivery({ type: "user", id: user.id }, formId, deliveryId);
  if (!("error" in result)) revalidatePath(destinationsPath(formId));
  return result;
}

export async function sendTestAction(formId: string, destinationId: string): Promise<{ statusCode: number } | { error: string }> {
  const user = await requirePageUser(destinationsPath(formId));
  // Never forward a resolver here — the seam is for tests; clients must
  // never influence how outbound URLs resolve (that is the SSRF guard).
  const result = await sendTestDestination({ type: "user", id: user.id }, formId, destinationId);
  // A 410 from the receiver auto-disables the destination mid-test — the
  // cards must reflect it, so revalidate whenever the test actually ran.
  if (!("error" in result)) revalidatePath(destinationsPath(formId));
  return result;
}
