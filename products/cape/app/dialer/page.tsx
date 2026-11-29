import { requirePageUser } from "@/lib/auth/require-page-user";
import Dialer from "./Dialer";

export const metadata = { title: "Dialer" };
export default async function DialerPage() {
  const user = await requirePageUser("/dialer");
  return <main className="fx-page"><Dialer userId={user.id} /></main>;
}
