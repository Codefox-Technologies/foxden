import { requireManagerPage } from "@/lib/auth/page-roles";
import Numbers from "./numbers/Numbers";
export const metadata = { title: "Numbers" };
export default async function Page() {
  await requireManagerPage();
  return <Numbers />;
}
