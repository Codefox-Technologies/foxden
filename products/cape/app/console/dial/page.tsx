import type { Metadata } from "next";
import { requirePageUser } from "@/lib/auth/require-page-user";
import DialHandoff from "./DialHandoff";

export const metadata: Metadata = { title: "Call with Cape" };

export default async function DialPage({ searchParams }: { searchParams: Promise<{ to?: string; contact?: string }> }) {
  const { to, contact } = await searchParams;
  await requirePageUser();
  return <DialHandoff to={to ?? null} contact={contact ?? null} />;
}
