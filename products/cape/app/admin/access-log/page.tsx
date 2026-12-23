import { requireManagerPage } from "@/lib/auth/page-roles";
import AccessLog from "./AccessLog";
export const metadata = { title: "Activity log" };
export default async function Page() {
  await requireManagerPage();
  return <AccessLog />;
}
