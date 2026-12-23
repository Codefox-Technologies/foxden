import { requirePageUser } from "@/lib/auth/require-page-user";
import CallerView from "../../CallerView";

export const metadata = { title: "All calls with this number" };
export default async function CallerPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  await requirePageUser();
  return <CallerView id={id} />;
}
