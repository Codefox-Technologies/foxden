"use client";

import { useEffect, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Alert } from "@/packages/brand/react/Notice";
import { afterSighting } from "@/lib/studio/sighting";
import { SIGHTING_COPY } from "@/lib/studio/words";
import { sightAdmin } from "./sighting";

/**
 * The browser lets Admin see it and the page is drawn again, once; if Admin still refuses, it never says
 * that the person is not signed in when they are.
 */
export function AdminSighting({ inbox, admin }: { inbox: string; admin: string | null }) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const lookedAgain = params.get("seen") === "1";
  const [said, setSaid] = useState<"checking" | "signed_out" | "not_confirmed" | "unreachable">("checking");
  useEffect(() => {
    let live = true;
    void sightAdmin(inbox).then((sighting) => {
      if (!live) return;
      const next = afterSighting(sighting, lookedAgain);
      if (next === "look_again") {
        const again = new URLSearchParams(params.toString());
        again.set("seen", "1");
        router.replace(`${pathname}?${again}`);
        return;
      }
      setSaid(next);
    });
    return () => {
      live = false;
    };
  }, [inbox, lookedAgain, params, pathname, router]);
  if (said === "checking") return <p className="growth-muted">{SIGHTING_COPY.checking}</p>;
  return (
    <Alert tone="warning">
      {SIGHTING_COPY[said]}
      {admin && said !== "unreachable" ? (
        <>
          {" "}
          <a href={admin}>{SIGHTING_COPY.openAdmin}</a>
        </>
      ) : null}
    </Alert>
  );
}
