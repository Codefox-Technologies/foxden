/**
 * An old path that live Twilio numbers and TwiML Bins may still point at. The signature is checked against the path Twilio
 * requested, this one, because the handler rebuilds the URL from the request's own path.
 */
export { POST } from "@/app/api/voice/twilio/conference-status/route";
export const dynamic = "force-dynamic";
