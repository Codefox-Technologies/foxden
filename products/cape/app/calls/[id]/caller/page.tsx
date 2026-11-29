import { requirePageUser } from "@/lib/auth/require-page-user";
import CallerView from "../../CallerView";

export const metadata = { title: "Caller history" };
export default async function CallerPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  await requirePageUser(`/calls/${encodeURIComponent(id)}/caller`);
  return <CallerView id={id} />;
}
