import type { Metadata } from "next";
import { requirePageUser } from "@/lib/auth/require-page-user";
import DialHandoff from "./DialHandoff";

export const metadata: Metadata = { title: "Call with Cape" };

/** Plan 06 P4: the small window Fennec's "Call with Cape" opens; it hands the number to the open console and closes. */
export default async function DialPage({ searchParams }: { searchParams: Promise<{ to?: string; contact?: string }> }) {
  const { to, contact } = await searchParams;
  const query = new URLSearchParams({ ...(to ? { to } : {}), ...(contact ? { contact } : {}) }).toString();
  await requirePageUser(`/console/dial${query ? `?${query}` : ""}`);
  return <DialHandoff to={to ?? null} contact={contact ?? null} />;
}
