import { requireManagerPage } from "@/lib/auth/page-roles";
import Hours from "./Hours";
export const metadata = { title: "Hours" };
export default async function Page() {
  await requireManagerPage("/admin/hours");
  return <Hours />;
}
