import { requireManagerPage } from "@/lib/auth/page-roles";
import Lists from "./Lists";
export const metadata = { title: "Lists" };
export default async function Page() {
  await requireManagerPage("/admin/lists");
  return <Lists />;
}
