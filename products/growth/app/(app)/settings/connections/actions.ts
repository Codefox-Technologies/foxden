"use server";

import { revalidatePath } from "next/cache";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { isRefused } from "@/lib/access/manage";
import { requireActionUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { addDestination, removeDestination, replaceSecret, testDestination, turnOffDestination, turnOnDestination } from "@/lib/destinations/destinations";
import { DESTINATION_COPY } from "@/lib/destinations/words";
import { saveDestinationEvents, setCarriesEmail, stopDestinationEvents } from "@/lib/outgoing-events/choose";
import { EVENTS_COPY } from "@/lib/outgoing-events/words";

/** Adding one and a new signing secret are this screen's alone: no tool carries an address or a secret. */

export type SecretState = ActionState<{ secret?: string; name?: string; destinationId?: string; warning?: string }>;

const refresh = (id?: string) => {
  revalidatePath("/settings/connections");
  if (id) revalidatePath(`/settings/connections/${id}`);
};

export async function addDestinationAction(_prev: SecretState, form: FormData): Promise<SecretState> {
  try {
    const done = await addDestination(getDb(), await requireActionUser(), { kind: form.get("kind"), name: form.get("name"), address: form.get("address") });
    if (isRefused(done)) return done;
    refresh();
    return {
      notice: DESTINATION_COPY.added(done.destination.name),
      name: done.destination.name,
      destinationId: done.destination.id,
      ...(done.secret ? { secret: done.secret } : {}),
      ...(done.warning ? { warning: done.warning } : {}),
    };
  } catch (err) {
    return actionError(err, "The destination could not be added. Try again.");
  }
}

export async function testDestinationAction(id: string, _prev: ActionState, _form: FormData): Promise<ActionState> {
  try {
    const done = await testDestination(getDb(), await requireActionUser(), id);
    if (isRefused(done)) return done;
    refresh(id);
    return done.arrived ? { notice: done.said } : { error: `The test post did not arrive: ${done.said}` };
  } catch (err) {
    return actionError(err, "The test could not be sent. Try again.");
  }
}

export async function turnOffDestinationAction(id: string, _prev: ActionState, _form: FormData): Promise<ActionState> {
  try {
    const done = await turnOffDestination(getDb(), await requireActionUser(), id);
    if (isRefused(done)) return done;
    refresh(id);
    return { notice: "Turned off: nothing is posted there." };
  } catch (err) {
    return actionError(err, "It could not be turned off. Try again.");
  }
}

export async function turnOnDestinationAction(id: string, _prev: ActionState, _form: FormData): Promise<ActionState> {
  try {
    const done = await turnOnDestination(getDb(), await requireActionUser(), id);
    if (isRefused(done)) return done;
    refresh(id);
    return { notice: done.tested ? `${done.tested.said} It is on again.` : "Turned on." };
  } catch (err) {
    return actionError(err, "It could not be turned on. Try again.");
  }
}

export async function replaceSecretAction(id: string): Promise<{ error?: string; secret?: string }> {
  try {
    const done = await replaceSecret(getDb(), await requireActionUser(), id);
    if (isRefused(done)) return done;
    refresh(id);
    return { secret: done.secret };
  } catch (err) {
    return actionError(err, "A new secret could not be made. Try again.");
  }
}

export async function saveDestinationEventsAction(id: string, _prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const done = await saveDestinationEvents(getDb(), await requireActionUser(), id, {
      types: form.getAll("types").map(String),
      carriesEmail: form.get("person") === "id_and_email",
      cap: form.get("cap"),
      fingerprint: form.get("fingerprint"),
    });
    if (isRefused(done)) return done;
    refresh(id);
    return { notice: EVENTS_COPY.saved };
  } catch (err) {
    return actionError(err, "The events could not be saved. Try again.");
  }
}

/** Leaving addresses out is for anyone; turning them on is a manager's, in the edit form. */
export async function setCarriesEmailAction(id: string, on: boolean, _prev: ActionState, _form: FormData): Promise<ActionState> {
  try {
    const done = await setCarriesEmail(getDb(), await requireActionUser(), id, on);
    if (isRefused(done)) return done;
    refresh(id);
    return { notice: on ? EVENTS_COPY.addressesOn : EVENTS_COPY.addressesOffDone };
  } catch (err) {
    return actionError(err, "That could not be changed. Try again.");
  }
}

/** For anyone: never held. */
export async function stopDestinationEventsAction(id: string, type: string, _prev: ActionState, _form: FormData): Promise<ActionState> {
  try {
    const done = await stopDestinationEvents(getDb(), await requireActionUser(), id, [type]);
    if (isRefused(done)) return done;
    refresh(id);
    return { notice: EVENTS_COPY.stopped };
  } catch (err) {
    return actionError(err, "It could not be stopped. Try again.");
  }
}

/** Anyone, once a minute. */
export async function sendEventSampleAction(id: string, type: string, _prev: ActionState, _form: FormData): Promise<ActionState> {
  try {
    const done = await testDestination(getDb(), await requireActionUser(), id, { eventType: type });
    if (isRefused(done)) return done;
    refresh(id);
    return done.arrived ? { notice: done.said } : { error: `The sample did not arrive: ${done.said}` };
  } catch (err) {
    return actionError(err, "The sample could not be sent. Try again.");
  }
}

export async function removeDestinationAction(id: string): Promise<{ error?: string }> {
  try {
    const done = await removeDestination(getDb(), await requireActionUser(), id);
    if (isRefused(done)) return done;
    refresh();
    return {};
  } catch (err) {
    return actionError(err, "It could not be removed. Try again.");
  }
}
