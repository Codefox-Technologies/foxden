import { requirePageUser } from "@/lib/auth/require-page-user";
import Worklist from "./Worklist";

export const metadata = { title: "Worklist" };
export default async function WorklistPage() {
  const user = await requirePageUser("/worklist");
  return <main className="fx-page"><Worklist userId={user.id} standalone /></main>;
}
