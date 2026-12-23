import type { Actor } from "@/lib/access/actor";
import { listTemplateInstalls } from "./install";
import { bundledTemplates } from "@/templates/catalog";
import { namespacedKey } from "@/lib/config/keys";
import { templatePreview } from "./preview";
import { listWorkspaceTemplates } from "./workspace-templates";

/** Never the package itself. A connection that can't propose configuration sees the shipped templates only. */
export async function listTemplatesOp(actor: Actor, category?: unknown) {
  const [installs, own] = await Promise.all([listTemplateInstalls(actor).catch(() => []), listWorkspaceTemplates(actor).catch(() => [])]);
  const entry = (kind: string, t: { key: string; name: string; summary: string; look: { category: string }; file: unknown; fixtures: Parameters<typeof templatePreview>[1] }) => {
    const p = templatePreview(t.file, t.fixtures);
    const live = installs.find((i) => i.template === t.key && !i.detachedAt);
    return {
      key: t.key, name: t.name, kind, summary: t.summary, category: t.look.category,
      boards: p.boards.map((b) => ({ name: b.name, record: b.record, views: b.views.map((v) => `${v.name} (${v.kind})`) })),
      automations: p.automations, dashboards: p.dashboards.map((d) => d.name), sampleRecords: p.samples,
      inUse: live ? { board: p.boards[0] ? namespacedKey(live.namespace, p.boards[0].key) : null } : null,
    };
  };
  const all = [
    ...own.map((w) => entry("workspace", w)),
    ...bundledTemplates().map((t) => entry(t.deep ? "package" : "library", t)),
  ];
  return { templates: typeof category === "string" && category ? all.filter((t) => t.category === category) : all, gallery: "/templates" };
}
