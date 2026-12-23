import { requirePageUser } from "@/lib/auth/require-page-user";
import CallLists from "./CallLists";

export const metadata = { title: "Call lists" };

export default async function CallListsPage() {
  const user = await requirePageUser();
  return <CallLists userId={user.id} admin={user.role === "admin"} />;
}
