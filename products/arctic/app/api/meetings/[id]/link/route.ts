import { NextResponse } from "next/server";
import { getMeeting } from "@/lib/db";
import { getSessionCtx } from "@/lib/auth";
import { clientsInvited } from "@/lib/client-door";
import { shareLinkNote } from "@/lib/edge-gate";
import { PLAYGROUND_PUBLIC_LINK_REFUSAL, PUBLIC_LINKS_OFF_REFUSAL, playgroundOn, publicLinksOff } from "@/lib/playground";
import {
  createMeetingLink,
  getMeetingLink,
  parseLinkExpiry,
  revokeMeetingLink,
  setMeetingLinkExpiry,
  setMeetingLinkForClients,
} from "@/lib/meeting-links";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** Owner only: somebody the meeting was shared with can open it but never mints or revokes its link. */
async function requireOwner(id: string) {
  const ctx = await getSessionCtx();
  if (!ctx) return { error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) };
  const meeting = await getMeeting(id, ctx.orgId, ctx.userId, ctx.email, ctx.role);
  if (!meeting) return { error: NextResponse.json({ error: "Not found" }, { status: 404 }) };
  if (meeting.createdBy !== ctx.userId) {
    return { error: NextResponse.json({ error: "Only the owner can manage the link" }, { status: 403 }) };
  }
  return { ctx, meeting };
}

export async function GET(_req: Request, { params }: Ctx) {
  const { id } = await params;
  const gate = await requireOwner(id);
  if (gate.error) return gate.error;
  // `note` says what a live link lets its holder do on this box (lib/edge-gate.ts), so the sheet never promises
  // "without signing in" where the server's shared password stands in front.
  return NextResponse.json({ link: await getMeetingLink(id), note: shareLinkNote(), clients: clientsInvited(gate.meeting) });
}

export async function POST(req: Request, { params }: Ctx) {
  if (playgroundOn()) return NextResponse.json({ error: PLAYGROUND_PUBLIC_LINK_REFUSAL }, { status: 403 });
  if (publicLinksOff()) return NextResponse.json({ error: PUBLIC_LINKS_OFF_REFUSAL }, { status: 403 });
  const { id } = await params;
  const gate = await requireOwner(id);
  if (gate.error) return gate.error;

  const body = (await req.json().catch(() => ({}))) as { expiresAt?: unknown };
  const expiry = parseLinkExpiry(body.expiresAt ?? null);
  if (expiry && typeof expiry === "object") return NextResponse.json(expiry, { status: 400 });

  const link = await createMeetingLink(id, gate.ctx.userId, expiry);
  if (!link) return NextResponse.json({ error: "Link storage unavailable" }, { status: 503 });
  return NextResponse.json({ link });
}

export async function PATCH(req: Request, { params }: Ctx) {
  if (playgroundOn()) return NextResponse.json({ error: PLAYGROUND_PUBLIC_LINK_REFUSAL }, { status: 403 });
  const { id } = await params;
  const gate = await requireOwner(id);
  if (gate.error) return gate.error;

  const body = (await req.json().catch(() => ({}))) as { expiresAt?: unknown; forClients?: unknown };
  if (typeof body.forClients === "boolean") {
    if (body.forClients && !clientsInvited(gate.meeting).length) return NextResponse.json({ error: "Nobody from outside was invited to this meeting" }, { status: 400 });
    await setMeetingLinkForClients(id, body.forClients);
    return NextResponse.json({ ok: true });
  }
  const expiry = parseLinkExpiry(body.expiresAt ?? null);
  if (expiry && typeof expiry === "object") return NextResponse.json(expiry, { status: 400 });

  await setMeetingLinkExpiry(id, expiry);
  return NextResponse.json({ ok: true });
}

export async function DELETE(_req: Request, { params }: Ctx) {
  const { id } = await params;
  const gate = await requireOwner(id);
  if (gate.error) return gate.error;

  await revokeMeetingLink(id);
  return NextResponse.json({ ok: true });
}
