import { requireManagerPage } from "@/lib/auth/page-roles";
import Ai from "./Ai";
export const metadata = { title: "AI" };
export default async function Page() {
  await requireManagerPage("/admin/ai");
  return <Ai />;
}
