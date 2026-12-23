import { createPlanAction } from "@/app/(app)/plans/actions";
import type { User } from "@/lib/auth/session";
import { goalKindsFor } from "@/lib/plans/words";
import { PlanDialog } from "./PlanForm";

export function NewCampaign({ user, money, people, quiet }: { user: User; money: boolean; people: Array<{ id: string; name: string; email: string }>; quiet?: boolean }) {
  return (
    <PlanDialog
      action={createPlanAction}
      start={{ name: "", brief: "", goalKind: "none", goalTarget: "", startsOn: "", endsOn: "", ownerId: user.kind === "person" ? user.id : "", budget: "", currency: "" }}
      owners={people}
      goalKinds={goalKindsFor(money, "none")}
      money={money}
      quiet={quiet}
    />
  );
}
