import { answerCall } from "../call";

/** `POST /r/<t>/api/open`. A reader arriving on an item (or the home): the visit it belongs to, made or continued. */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = (request: Request, { params }: { params: Promise<{ token: string }> }) => answerCall("open", request, params);
