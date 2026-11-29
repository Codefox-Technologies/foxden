import type { ReactNode } from "react";
import { InAdminProvider } from "./InAdmin";
import { settingsInAdmin } from "@/lib/config/in-admin";

/**
 * Hands every settings section what Codefox Admin holds for this Cape (`lib/config/in-admin.ts`), read on the server
 * for each request. A template rather than the layout: the layout is also drawn by the browser checks, which bundle
 * it for a browser and must not pull the server's configuration in with it.
 */
export default function AdminTemplate({ children }: { children: ReactNode }) {
  return <InAdminProvider value={settingsInAdmin()}>{children}</InAdminProvider>;
}
