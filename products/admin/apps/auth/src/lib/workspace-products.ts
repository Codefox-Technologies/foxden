import { SUITE_APPS, type SuiteLink } from "@codefox/shared/apps/registry.ts";
import type { AppId } from "@codefox/shared/contracts/events.ts";
import type { AppMirror } from "@/modules/mirror/service";
import { consoleLinks } from "./console-apps";

/** What Admin calls each product. Membership always comes from the suite registry; nothing here is a path into one. */
export const PRODUCT_GUIDES: Partial<Record<AppId, { name: string; description: string }>> = {
  fennec: { name: "Fennec CRM", description: "Relationships, pipelines and the next deal." },
  recall: { name: "Arctic Meet", description: "Meetings remembered. Notes ready to use." },
  corsac: { name: "Corsac Sign", description: "From the first draft to the final signature." },
  pampas: { name: "Pampas Forms", description: "Forms that bring the right information in." },
  communications: { name: "Culpeo Agent", description: "One inbox for your customers and your team." },
  cape: { name: "Cape Calls", description: "Customer calls, with the context beside them." },
  library: { name: "Vulpes Library", description: "A shared home for documents and knowledge." },
};

/** A product's full name ("Arctic Meet"), the one every Admin screen uses; the registry's short name where Admin has no guide, then the id. */
export function productName(app: AppId): string {
  return PRODUCT_GUIDES[app]?.name ?? SUITE_APPS.find((a) => a.id === app)?.name ?? app;
}

/**
 * Who manages a product's people, in the words the Products and feed pages draw. A product that reads who may use it
 * from Admin but keeps levels its own (Arctic paired with Admin) is neither "Managed in Admin" nor managed there: it
 * says both halves. `null` when the product says nothing.
 */
export function peopleManagedLabel(mirror: Pick<AppMirror, "app" | "peopleManagedBy" | "membershipManagedBy">): string | null {
  if (mirror.peopleManagedBy === "admin") return "Managed in Admin";
  if (mirror.membershipManagedBy === "admin") return `Access in Admin, levels in ${productName(mirror.app)}`;
  return mirror.peopleManagedBy ? `Managed in ${productName(mirror.app)}` : null;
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

export function productConnectionMessage(product: WorkspaceProduct): string {
  switch (product.mirror?.status) {
    case "ok": return "Admin can reach this product.";
    case "unreachable": return "Admin could not reach this product. Check its address and whether it is running, then try again.";
    case "unauthorized": return "This product refused the connection. Check its pairing with Admin.";
    case "not_configured": return "The product is listed in your suite, but its connection to Admin is incomplete.";
    default: return "This product does not report its status to Admin yet.";
  }
}
