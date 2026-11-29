/**
 * The gardener's own card on Settings, Brain (B3): when it tends, where, and how its latest round went.
 */
import { and, eq, like, sql } from "drizzle-orm";
import { CardBody, CardSep } from "@/packages/brand/react/Card";
import { gardenOptions } from "@/lib/brain/garden/options";
import { gardenPeriod } from "@/lib/brain/garden/schedule";
import { orgSwitch } from "@/lib/brain/settings";
import { getDb } from "@/lib/db/client";
import { brainRuns } from "@/lib/db/schema";
import { organisationDefaults } from "@/lib/notifications/defaults";
import type { CardParts } from "./types";

const DAYS = ["Mondays", "Tuesdays", "Wednesdays", "Thursdays", "Fridays", "Saturdays", "Sundays"];

export async function GardenCard({ organisationId }: { organisationId: string }): Promise<CardParts> {
  const db = getDb();
  const o = gardenOptions((await orgSwitch(db, organisationId, "garden")).options);
  const zone = (await organisationDefaults(db, organisationId)).timeZone;
  const { period } = gardenPeriod(new Date(), o, zone);
  const rows = await db
    .select({ status: brainRuns.status, n: sql<number>`count(*)::int` })
    .from(brainRuns)
    .where(and(eq(brainRuns.organisationId, organisationId), eq(brainRuns.capability, "garden"), like(brainRuns.slot, `%:${period}`)))
    .groupBy(brainRuns.status);
  const count = (s: string) => rows.find((r) => r.status === s)?.n ?? 0;
  const tended = count("done") + count("stopped");
  const when = `${o.cadence === "weekly" ? `on ${DAYS[o.weekday - 1]}` : "every day"} from ${String(o.hour).padStart(2, "0")}:00 (${zone})`;
  return {
    extra: (
      <>
        <CardSep />
        <CardBody>
          <p>
            {`Tends ${when}. `}
            {tended ? `${tended} ${tended === 1 ? "space" : "spaces"} tended this round${count("stopped") ? `, ${count("stopped")} stopped early` : ""}${count("failed") ? `, ${count("failed")} to try again` : ""}.` : "No space tended yet this round."}
          </p>
        </CardBody>
      </>
    ),
    details: (
      <p>
        {`Tends every space its agent can open, ${when}, and sends each space's managers a short note. It points links written with an old name at the page's title and links mentions of pages nothing links to, with no AI; with AI, it corrects a page the newer pages linking to it contradict. With suggestions on, it also offers links by meaning, renditions and merges, each for a person to accept. Nothing is deleted, and each run can be undone in one action. Mirrored spaces are left alone. A manager can ask it to tend one space now, from that space's Checks view.`}
      </p>
    ),
  };
}
