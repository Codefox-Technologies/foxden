import { WorkspaceHeader } from "@/components/workspace";
import { AiLimitsAndModels } from "@/app/(console)/usage/setup-sections";
import { requireAdmin } from "@/lib/session";
import { maySetUp } from "@/modules/signin/demo-door";

export const metadata = { title: "AI limits and models" };
export const dynamic = "force-dynamic";

/**
 * What each product may spend on AI, which model answers each product and tier, and the models an owner vouched
 * for. All three are read here; a product's own ceilings and routing are edited on its page, opened from its name.
 */
export default async function AiModels() {
  const admin = await requireAdmin();
  return <div className="admin-page">
    <WorkspaceHeader title="Limits and models" description="Open a product to change its limits and models." back={{ href: "/usage", label: "AI" }} />
    <AiLimitsAndModels canWrite={maySetUp(admin)} />
  </div>;
}
