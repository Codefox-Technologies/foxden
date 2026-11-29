/**
 * Legacy path for `/api/voice/twilio/conference-status` (driver slice 0, DR §4.5). The live
 * Twilio number and the two TwiML Bins still point at `/api/voice/*`, so this
 * serves the same handler byte for byte until they are repointed. The
 * signature is still checked against the path Twilio actually requested —
 * this one — because the handler rebuilds the URL from the request's own path.
 */
export { POST } from "@/app/api/voice/twilio/conference-status/route";
export const dynamic = "force-dynamic";
