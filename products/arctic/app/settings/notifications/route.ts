import { notificationSettingsRedirect } from "@codefox/shared/notifications/inbox-http.ts";
import { withBasePath } from "@codefox/shared/http/base-path.ts";

/** What reaches a person is chosen from the bell. The recap mails already sent link here. */
export const dynamic = "force-dynamic";
export const GET = () => notificationSettingsRedirect(process.env, "recall", withBasePath("/"));
