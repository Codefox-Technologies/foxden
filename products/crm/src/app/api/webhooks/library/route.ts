import { NextRequest, NextResponse } from "next/server";
import { libraryEventKey, libraryToFennecEventSchema, verifyLibraryToFennec } from "@codefox/shared/contracts/library-fennec.ts";
import { env, features } from "@/config/env";
import { libraryOrgId } from "@/modules/library/pair";
import { handleSignedWebhook } from "../signed-webhook";

export const runtime = "nodejs";

/**
 * Library's events about a room linked to a deal (phase 2's deal rooms), on
 * `@codefox/shared/contracts/library-fennec.ts`: a visit, a question, a version
 * published to the room. The signed-webhook shell, as Cape's: the pair gate, the
 * IP rate limit, the timestamped signature over the RAW body, then the event
 * must parse and be for this instance's organisation before anything is
 * stored. The idempotency key is the event's own id from the signed body, so a
 * retried event is taken once. The worker does the rest
 * (`modules/capture/library-room.ts`).
 */
export async function POST(req: NextRequest): Promise<NextResponse> {
  const secret = env().LIBRARY_FENNEC_SECRET;
  return handleSignedWebhook(req, {
    enabled: features.libraryPair(),
    secret,
    source: "library",
    displaySource: "Vulpes",
    verify: (rawBody, headers) => verifyLibraryToFennec({ rawBody, headers, secret: secret! }).ok,
    admit: (payload) => {
      const parsed = libraryToFennecEventSchema.safeParse(payload);
      if (!parsed.success) return NextResponse.json({ error: "invalid_body" }, { status: 400 });
      return parsed.data.orgId === libraryOrgId() ? null : NextResponse.json({ error: "unknown_org" }, { status: 403 });
    },
    idempotencyKey: (payload) => {
      const parsed = libraryToFennecEventSchema.safeParse(payload);
      return parsed.success ? libraryEventKey(parsed.data) : null;
    },
  });
}
