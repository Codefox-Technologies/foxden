"use client";

import { useEffect, useState } from "react";
import { AppRecord } from "@brand/react/OtherApp";
import { api } from "@/lib/api";
import { fennecClientLines } from "@/lib/fennec-words";
import { useFennecPeople } from "@/lib/use-fennec-people";
import type { InvitedAttendee } from "@/lib/types";

const CLIENT_LINES = 3;

/** `before`: the meeting is still to come or on now, so each record also shows what is worth knowing first. */
export function FennecClients({ attendees, on, before }: { attendees: readonly InvitedAttendee[]; on: boolean; before: boolean }) {
  const outside = attendees.filter((a) => !a.isOrgMember).map((a) => a.email);
  const people = useFennecPeople(outside, on);
  const lines = fennecClientLines(attendees, people);
  const know = useWorthKnowing(outside, on && before && lines.length > 0);
  if (lines.length === 0) return null;
  return (
    <ul aria-label="In Customers" className="mt-2 flex flex-col gap-1 text-xs text-muted-foreground">
      {lines.slice(0, CLIENT_LINES).map((line) => (
        <li key={line.url}>
          <AppRecord app="fennec" size="sm" name={line.who} detail={[line.standing, line.owner && `Owner: ${line.owner}`].filter(Boolean).join(" · ")} href={line.url} />
          {know[line.url] && (
            <ul aria-label={`Worth knowing about ${line.who}`} className="mt-1 flex flex-col gap-1 text-sm text-foreground">
              {know[line.url].map((said) => (
                <li key={said} className="[overflow-wrap:anywhere]">{said}</li>
              ))}
            </ul>
          )}
        </li>
      ))}
      {lines.length > CLIENT_LINES && <li>and {lines.length - CLIENT_LINES} more in Customers</li>}
    </ul>
  );
}

const NOTHING: Record<string, string[]> = {};

/** Asked once for these people; an answer for other people is never shown for these. */
function useWorthKnowing(emails: readonly string[], on: boolean): Record<string, string[]> {
  const key = on ? [...new Set(emails.map((e) => e.trim().toLowerCase()))].sort().join("\n") : "";
  const [answer, setAnswer] = useState({ key: "", know: NOTHING });
  useEffect(() => {
    if (!key) return;
    let live = true;
    void api.worthKnowing(key.split("\n")).then((know) => {
      if (live) setAnswer({ key, know });
    });
    return () => {
      live = false;
    };
  }, [key]);
  return answer.key === key ? answer.know : NOTHING;
}
