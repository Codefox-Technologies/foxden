import { notificationSettingsRedirect } from "@codefox/shared/notifications/inbox-http.ts";

/** What reaches a person is chosen from the bell. Every mail Library has sent links here. */
export const dynamic = "force-dynamic";
export const GET = () => notificationSettingsRedirect(process.env, "library");
