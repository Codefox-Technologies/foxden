import { requireManagerPage } from "@/lib/auth/page-roles";
import Provider from "./Provider";
export const metadata = { title: "Phone provider" };
export default async function Page() {
  await requireManagerPage("/admin/provider");
  return <Provider />;
}
