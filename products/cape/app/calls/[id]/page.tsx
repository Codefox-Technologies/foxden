import { requirePageUser } from "@/lib/auth/require-page-user";
import CallView from "../CallView";

export const metadata = { title: "Call" };
export default async function CallPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  await requirePageUser();
  return <CallView id={id} />;
}
