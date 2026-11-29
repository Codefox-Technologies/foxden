import { answerCall } from "../call";

/** `POST /r/<t>/api/ask`. A question on an item or a part of it; a form posted without script is answered 303 back to `?asked=1#ask`. */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = (request: Request, { params }: { params: Promise<{ token: string }> }) => answerCall("ask", request, params);
