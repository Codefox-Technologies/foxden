import type { ReactNode } from "react";
import { requirePageUser } from "@/lib/auth/require";
import { SignedInChrome } from "@/components/shell/SignedInChrome";

/** A layout is not an auth boundary in Next, so every page below asks for its person again. */
export const dynamic = "force-dynamic";

export default async function AppLayout({ children }: { children: ReactNode }) {
  const user = await requirePageUser();
  return <SignedInChrome user={user}>{children}</SignedInChrome>;
}
