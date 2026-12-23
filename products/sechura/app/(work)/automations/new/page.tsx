import { requirePageActor } from "@/lib/auth/page";
import { withReadSnapshot } from "@/lib/db/tx";
import { builderModel } from "@/lib/automations/view/builder";
import { PageHead } from "@/components/shell/PageHead";
import { AutomationBuilder } from "@/components/automations/AutomationBuilder";
import type { Draft } from "@/lib/ui/automations";
import { RECIPES, recipeDraft } from "@/components/automations/recipes";

export const dynamic = "force-dynamic";
export const metadata = { title: "New automation" };

export default async function NewAutomationPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const actor = await requirePageActor("/automations/new");
  const sp = await searchParams;
  const model = await withReadSnapshot((tx) => builderModel(tx, actor));
  const recipe = typeof sp.recipe === "string" ? RECIPES.find((r) => r.id === sp.recipe) : undefined;
  // From the gallery no type is chosen yet, so it is the recipe's first blank rather than whichever type sorts
  // first.
  const given = typeof sp.type === "string" && model.types.some((t) => t.key === sp.type) ? sp.type : null;
  const type = given ?? (recipe ? "" : model.types[0]?.key ?? "");
  const initial: Draft = recipe ? recipeDraft(recipe, type, model.types.find((t) => t.key === type)?.fields ?? []) : {
    mode: "create", key: "", name: "", objectType: type, boards: [],
    trigger: { kind: "record.created" }, match: "all", conditions: [], customCondition: null, actions: [],
  };
  return (
    <div className="wl-page">
      <PageHead back={{ href: "/automations", label: "Automations" }} title="New automation"
        description="When something happens, do something." />
      <AutomationBuilder model={model} initial={initial} />
    </div>
  );
}
