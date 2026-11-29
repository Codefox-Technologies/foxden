import type { ReactNode } from "react";
import { requirePageUser } from "@/lib/auth/require";
import { SignedInChrome } from "@/components/shell/SignedInChrome";

/**
 * The signed-in chrome. Every page below asks for its person again (a layout is not an auth boundary
 * in Next); this one loads what the rail and the palette draw, already filtered by access (SignedInChrome).
 */
export const dynamic = "force-dynamic";

export default async function AppLayout({ children }: { children: ReactNode }) {
  const user = await requirePageUser();
  return <SignedInChrome user={user}>{children}</SignedInChrome>;
}
