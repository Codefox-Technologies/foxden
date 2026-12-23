import { requireManagerPage } from "@/lib/auth/page-roles";
import Hours from "./Hours";
export const metadata = { title: "Opening hours" };
export default async function Page() {
  await requireManagerPage();
  return <Hours />;
}
