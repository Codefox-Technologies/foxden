/**
 * What the other apps hold for a signed-in client. Each is asked on every visit, for an address a code has reached and
 * the clients it is let in for, and decides by its own rules. One that is off or slow leaves its part out and is named.
 */
import type { AppId } from "@codefox/shared/contracts/events.ts";
import type { Peer } from "@codefox/shared/contracts/peer.ts";
import { originFor } from "@codefox/shared/apps/registry.ts";
import type { LibraryObjectApp } from "@codefox/shared/storage/library-apps.ts";
import { suiteCall } from "@codefox/shared/suite/call.ts";
import { doorEnded, doorHolds, doorOpen, type DoorHoldsAnswer, type DoorOpen } from "@codefox/shared/suite/client-door-messages.ts";
import { arcticPeer, corsacDoor, filesSecret } from "@/lib/config/env";
import { askSignedDocumentView } from "@/lib/integrations/corsac/door";
import { fetchReference } from "@/lib/rooms/references/deliver";
import type { DoorVisitor } from "./session";

export const DOOR_APPS = [
  "corsac",
  "pampas",
  "communications",
  "recall",
  "sechura",
] as const satisfies readonly AppId[];
export type DoorApp = (typeof DOOR_APPS)[number];
export const isDoorApp = (app: string): app is DoorApp => (DOOR_APPS as readonly string[]).includes(app);

const READ_TIMEOUT_MS = 3_000;
const CHANGE_TIMEOUT_MS = 8_000;

/** An app whose one secret with Library is the one its files are kept here with. */
function filesPeer(app: Extract<DoorApp, LibraryObjectApp>): Peer | null {
  const [origin, secret] = [originFor(app, process.env), filesSecret(app)];
  return origin && secret ? { origin, secret } : null;
}

function peerOf(app: DoorApp): Peer | null {
  switch (app) {
    case "corsac":
      return corsacDoor();
    case "recall":
      return arcticPeer();
    case "pampas":
    case "communications":
      return filesPeer(app);
    case "sechura":
      return filesPeer(app);
  }
}

const said = (who: DoorVisitor) => ({ email: who.email, companyIds: [...new Set(who.as.map((p) => p.companyId))].slice(0, 50) });

/** `off`: not connected, or a build with no such part, so nothing is missing. */
export type Held = { state: "off" } | { state: "silent" } | ({ state: "held" } & DoorHoldsAnswer);

export async function heldIn(app: DoorApp, who: DoorVisitor): Promise<Held> {
  const peer = peerOf(app);
  if (!peer) return { state: "off" };
  const answer = await suiteCall(doorHolds, said(who), { from: "library", to: app, peer, timeoutMs: READ_TIMEOUT_MS });
  if (answer.ok) return { state: "held", ...answer.data };
  return { state: answer.why === "no_door" ? "off" : "silent" };
}

/** Where one of those is, for this person, now. */
export async function wayInto(app: DoorApp, who: DoorVisitor, what: DoorOpen["what"], id: string): Promise<string | null> {
  const peer = peerOf(app);
  const answer = peer ? await suiteCall(doorOpen, { ...said(who), what, id, ...(what === "new" ? { name: who.as[0]!.name } : {}) }, { from: "library", to: app, peer, timeoutMs: CHANGE_TIMEOUT_MS }) : null;
  return answer?.ok && answer.data.state === "open" ? answer.data.url : null;
}

/** A signed copy, handed over as a room hands one: Corsac decides again, and the bytes are checked and never kept. */
export async function signedCopy(who: DoorVisitor, id: string): Promise<{ title: string; bytes: Uint8Array } | null> {
  const held = await heldIn("corsac", who);
  const copy = held.state === "held" ? held.shared.find((d) => d.id === id) : undefined;
  if (!copy?.sha256) return null;
  const { organisationId, email } = who;
  const answer = await askSignedDocumentView({ organisationId, documentId: id, sha256: copy.sha256, outsider: { email, verified: true }, room: { id: "client-door", name: "Client sign-in" } });
  if (!("allow" in answer)) return null;
  const got = await fetchReference(organisationId, { app: "corsac", type: "signed-document", id, versionId: null, sha256: copy.sha256, title: copy.title }, answer.url);
  return got.ok ? { title: copy.title, bytes: got.bytes } : null;
}

/** Tells an app somebody was shut out of a client; throws to be tried again. An app that is not connected has nothing to end. */
export async function tellEnded(app: DoorApp, ended: { email: string; companyId: string }): Promise<void> {
  const peer = peerOf(app);
  if (!peer) return;
  const answer = await suiteCall(doorEnded, ended, { from: "library", to: app, peer, timeoutMs: CHANGE_TIMEOUT_MS });
  if (!answer.ok) throw new Error(`${app} did not take a client's end (${answer.why})`);
}
