import type { Metadata } from "next";
import { AuthScreen } from "@/components/brand/AuthScreen";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Approval", robots: { index: false, follow: false, nocache: true }, referrer: "no-referrer" };

const MESSAGE: Record<string, { alert: boolean; text: string }> = {
  recorded: { alert: false, text: "Thank you. Your decision is recorded." },
  changed: { alert: true, text: "The request changed since this email was sent, so nothing was recorded. You'll get a new email with the updated request." },
  expired: { alert: true, text: "This link has expired or has already been used." },
  refused: { alert: true, text: "This decision can't be made with this link." },
  limited: { alert: true, text: "Too many attempts from here. Try again in a minute." },
};

export default async function ApproveDonePage({ searchParams }: { searchParams: Promise<{ r?: string }> }) {
  const m = MESSAGE[(await searchParams).r ?? ""] ?? MESSAGE.expired!;
  return (
    <AuthScreen title="Approval">
      <p role={m.alert ? "alert" : "status"} className={m.alert ? "fx-screen-alert" : "fx-screen-body"}>{m.text}</p>
    </AuthScreen>
  );
}
