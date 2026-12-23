import { currentActor } from "@/lib/auth/cookies";
import { requireCapability } from "@/lib/access/capabilities";
import { isDomainError } from "@/lib/core/errors";
import { getWorkspaceTemplate, packageJson } from "@/lib/templates/workspace-templates";
import { bundledTemplate } from "@/templates/catalog";

/** A workspace template is read as the person asking, who must be allowed to propose configuration. */
export async function GET(_req: Request, { params }: { params: Promise<{ key: string }> }) {
  const { key } = await params;
  try {
    const actor = await currentActor();
    if (!actor) return new Response("Sign in first", { status: 401 });
    requireCapability(actor, "config.propose");
    const shipped = bundledTemplate(key);
    const t = shipped ? { file: shipped.file, fixtures: shipped.deep ? null : shipped.fixtures, name: shipped.name } : await getWorkspaceTemplate(actor, key);
    const name = `${t.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "template"}.sechura-template.json`;
    return new Response(packageJson(t.file, t.fixtures), {
      headers: { "content-type": "application/json; charset=utf-8", "content-disposition": `attachment; filename="${name}"`, "cache-control": "no-store" },
    });
  } catch (e) {
    if (isDomainError(e)) return new Response(e.code === "not_found" ? "Not found" : "Forbidden", { status: e.code === "not_found" ? 404 : 403 });
    throw e;
  }
}
