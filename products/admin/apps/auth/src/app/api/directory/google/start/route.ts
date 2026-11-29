import { startConnect } from "@/lib/directory-routes";

/** Send an owner to Google's consent for this org's Workspace directory. */
export const dynamic = "force-dynamic";

export function GET(request: Request) {
  return startConnect(request, "google");
}
