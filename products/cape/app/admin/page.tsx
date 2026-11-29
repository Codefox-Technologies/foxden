import { requireManagerPage } from "@/lib/auth/page-roles";
import Setup from "./Setup";
export const metadata = { title: "Settings" };
export default async function Page() {
  await requireManagerPage("/admin");
  return <Setup />;
}
