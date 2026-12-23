import { notificationSettingsRedirect } from "@codefox/shared/notifications/inbox-http.ts";

/** Digests already sent link here. */
export const dynamic = "force-dynamic";
export const GET = () => notificationSettingsRedirect(process.env, "sechura");
