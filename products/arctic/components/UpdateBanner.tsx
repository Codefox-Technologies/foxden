"use client";
import { usePathname } from "next/navigation";
import { useSession } from "next-auth/react";
import { UpdateBanner as SuiteUpdateBanner } from "@brand/react/Updates";
import { isGuestPage } from "@/lib/guest-pages";

/** Never on a guest's page (a booking link, a shared meeting), even when a signed-in person opens it. */
export function UpdateBanner() {
  const { status } = useSession();
  const pathname = usePathname() ?? "/";
  const enabled = status === "authenticated" && !isGuestPage(pathname);
  return <SuiteUpdateBanner product="arctic" app="recall" enabled={enabled} />;
}
