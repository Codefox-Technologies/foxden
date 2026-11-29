import { NextRequest, NextResponse } from "next/server";
import { z } from "zod/v3";
import { env, features } from "@/config/env";
import { db } from "@/db/client";
import { getAllowedUser } from "@/lib/session";
import { hostIsSafe } from "@/common/outbound";
import { removeSubscription, saveSubscription } from "@/modules/notifications/service";

export const runtime = "nodejs";

const subscriptionSchema = z.object({
  endpoint: z.string().url(),
  keys: z.object({ p256dh: z.string().min(1), auth: z.string().min(1) }),
});

/** Expose the VAPID public key so the client can subscribe. */
export async function GET(): Promise<NextResponse> {
  if (!features.push()) return NextResponse.json({ enabled: false });
  return NextResponse.json({ enabled: true, publicKey: env().VAPID_PUBLIC_KEY });
}

export async function POST(req: NextRequest): Promise<NextResponse> {
  const user = await getAllowedUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const parsed = subscriptionSchema.safeParse(await req.json());
  if (!parsed.success) {
    return NextResponse.json({ error: "invalid subscription" }, { status: 400 });
  }
  // The endpoint is a fetch target the client chooses and we store for the push
  // worker to POST to later. webpush issues an https request with certificate
  // verification whatever we save, so this is not a plaintext-internal-POST
  // primitive — but `z.string().url()` alone would still let a signed-in user
  // park an arbitrary internal host in the table. Same host guard the call
  // pipeline uses, at save time.
  const endpoint = new URL(parsed.data.endpoint);
  if (endpoint.protocol !== "https:" || !(await hostIsSafe(endpoint.hostname))) {
    return NextResponse.json({ error: "invalid subscription" }, { status: 400 });
  }

  await saveSubscription(db, user.id, parsed.data);
  return NextResponse.json({ ok: true });
}

export async function DELETE(req: NextRequest): Promise<NextResponse> {
  const user = await getAllowedUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const body = (await req.json().catch(() => ({}))) as { endpoint?: string };
  if (body.endpoint) await removeSubscription(db, user.id, body.endpoint);
  return NextResponse.json({ ok: true });
}
