"use client";

import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef } from "react";
import { toast } from "@/packages/brand/react/toast-store";

/** Shown for `?made=1`. The mark leaves the address, so a refresh or Back does not say it again. */
export function NewSpaceWelcome({ name, group, pinned }: { name: string; group: string | null; pinned: boolean }) {
  const router = useRouter();
  const pathname = usePathname();
  const said = useRef(false);
  useEffect(() => {
    if (said.current) return;
    said.current = true;
    toast(`${name} is ready.`, {
      tone: "success",
      description: `${group ? `It is under ${group} in your sidebar${pinned ? ", pinned so it stays there" : ""}. ` : ""}You manage it: add people from More, People and settings.`,
    });
    router.replace(pathname);
  }, [group, name, pathname, pinned, router]);
  return null;
}
