import { SUITE_APPS, type SuiteLink } from "@codefox/shared/apps/registry.ts";
import type { AppId } from "@codefox/shared/contracts/events.ts";
import type { AppMirror } from "@/modules/mirror/service";
import { consoleLinks } from "./console-apps";

/** What Admin calls each product. Membership always comes from the suite registry; nothing here is a path into one. */
const PRODUCT_GUIDES: Partial<Record<AppId, { name: string; description: string }>> = {
  fennec: { name: "Fennec CRM", description: "Relationships, pipelines and the next deal." },
  recall: { name: "Arctic Meet", description: "Meetings remembered. Notes ready to use." },
  corsac: { name: "Corsac Sign", description: "From the first draft to the final signature." },
  pampas: { name: "Pampas Forms", description: "Forms that bring the right information in." },
  communications: { name: "Culpeo Agent", description: "One inbox for your customers and your team." },
  cape: { name: "Cape Calls", description: "Customer calls, with the context beside them." },
  library: { name: "Vulpes Library", description: "A shared home for documents and knowledge." },
  sechura: { name: "Sechura Work", description: "Boards, records, approvals and automations." },
  growth: { name: "Swift Growth", description: "Email campaigns and audiences." },
};

/** A product's full name ("Arctic Meet"), the one every Admin screen uses; the registry's short name where Admin has no guide, then the id. */
export function productName(app: AppId): string {
  return PRODUCT_GUIDES[app]?.name ?? SUITE_APPS.find((a) => a.id === app)?.name ?? app;
}

export type WorkspaceProduct = SuiteLink & { mirror: AppMirror | null; state: "connected" | "attention" | "unknown"; statusLabel: string; description: string };

export function workspaceProducts(source: Record<string, string | undefined>, mirrors: readonly AppMirror[]): WorkspaceProduct[] {
  return consoleLinks(source).filter(link => !link.current).map(link => {
    const mirror = mirrors.find(row => row.app === link.id) ?? null;
    const state = mirror?.status === "ok" ? "connected" : mirror ? "attention" : "unknown";
    const statusLabel = state === "connected" ? "Connected" : !mirror ? "Status unavailable" : mirror.status === "unreachable" ? "Not reachable" : "Needs connection";
    return { ...link, name: PRODUCT_GUIDES[link.id]?.name ?? link.name, mirror, state, statusLabel, description: PRODUCT_GUIDES[link.id]?.description ?? link.tagline };
  });
}
