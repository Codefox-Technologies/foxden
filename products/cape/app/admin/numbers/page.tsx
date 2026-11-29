import { requireManagerPage } from "@/lib/auth/page-roles";
import Numbers from "./Numbers";
export const metadata = { title: "Numbers" };
export default async function Page() {
  await requireManagerPage("/admin/numbers");
  return <Numbers />;
}
