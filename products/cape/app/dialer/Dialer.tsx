"use client";

import { useRouter } from "next/navigation";
import DialPad, { type DialPurpose } from "../console/DialPad";
import { useConsoleDial } from "../console/dial-bridge";

/**
 * The Dialer page — the console's dial pad on its own page in the rail, with the
 * number in use always shown, so an agent can switch region (a South African, US or UK line) before a call. The call is
 * the console's (its session, its line): this page dials through it, as a worklist row calls back, then opens the console.
 */
export default function Dialer({ userId }: { userId: string }) {
  const dial = useConsoleDial();
  const router = useRouter();
  // The console's offline reason speaks of calling back; here it is a call.
  const why = dial.reason?.startsWith("Go available") ? "Go available to make a call." : dial.reason;
  return <DialPad variant="dialer" available={dial.ready} why={why} lines={dial.lines} basis={dial.basis} lineKey={`cape-dial-from:${userId}`}
    onDial={async (to: string, fromNumberId: string | null, purpose: DialPurpose) => { await dial.dial(to, fromNumberId, purpose); router.push("/console"); }} />;
}
