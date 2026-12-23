import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { DoorPage } from "@/components/door/DoorPage";
import { VisitorMessage } from "@/components/rooms/VisitorShell";
import { VerifyStep } from "@/components/shares/OutsideSteps";
import { email as mailConfig } from "@/lib/config/env";
import { getDb } from "@/lib/db/client";
import { DOOR_APPS, heldIn } from "@/lib/door/apps";
import { doorOn } from "@/lib/door/people";
import { doorRooms } from "@/lib/door/rooms";
import { closingZone } from "@/lib/rooms/closing";
import { doorAskAction, doorEnterAction, doorLeaveAction } from "./actions";
import { loadChrome, loadVisitor } from "./load";

/** The client door: what the company shares with somebody at a client, once they have shown their address is theirs. */
export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const chrome = doorOn() ? await loadChrome() : null;
  return { title: chrome ? chrome.organisation : "Sign in" };
}

export default async function ClientDoor() {
  if (!doorOn()) notFound();
  const [who, chrome] = await Promise.all([loadVisitor(), loadChrome()]);
  if (!who || !chrome) {
    const from = chrome ? chrome.organisation : "us";
    return mailConfig() ? (
      <VisitorMessage door={chrome ?? undefined} title="Sign in" hint={`See what ${from} shares with you. There is no password: a code is sent to your email.`}>
        <VerifyStep
          bound={null}
          request={doorAskAction}
          check={doorEnterAction}
          hint={`The address ${from} knows you by.`}
          sent={`If ${from} has let that address in, a code is on its way to it. None after a few minutes? Ask the person you work with there.`}
        />
      </VisitorMessage>
    ) : (
      <VisitorMessage door={chrome ?? undefined} title="This cannot be opened right now" hint="Signing in takes a code by email, which cannot be sent at the moment. Ask the person you work with." />
    );
  }
  const db = getDb();
  const [rooms, zone, held] = await Promise.all([doorRooms(db, who), closingZone(db, who.organisationId), Promise.all(DOOR_APPS.map(async (app) => ({ app, held: await heldIn(app, who) })))]);
  return <DoorPage door={chrome} name={who.as[0]!.name} email={who.email} rooms={rooms} held={held} zone={zone} leave={doorLeaveAction} />;
}
