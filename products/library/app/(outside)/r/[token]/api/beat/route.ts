import { answerCall } from "../call";

/** `POST /r/<t>/api/beat`. A heartbeat: reading seconds on an item and its parts, clamped to the wall clock; `final` for the leaving beacon. */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = (request: Request, { params }: { params: Promise<{ token: string }> }) => answerCall("beat", request, params);
