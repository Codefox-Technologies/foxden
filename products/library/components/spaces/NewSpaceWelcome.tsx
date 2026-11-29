"use client";

import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef } from "react";
import { toast } from "@/packages/brand/react/toast-store";

/**
 * What a person is told on arriving in the space they have just made (`?made=1`, from New space): that it exists, where
 * it now lives in their sidebar, and that they manage it. Said once: the mark leaves the address, so a refresh or Back
 * does not say it again.
 */
export function NewSpaceWelcome({ name, group, pinned }: { name: string; /** Its type's name in the sidebar ("Clients"). */ group: string | null; /** It was pinned for its maker, because its group shows only some of its spaces. */ pinned: boolean }) {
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
