import { startConnect } from "@/lib/directory-routes";

/** Send an owner to Microsoft's admin consent for this org's directory. */
export const dynamic = "force-dynamic";

export function GET(request: Request) {
  return startConnect(request, "entra");
}
