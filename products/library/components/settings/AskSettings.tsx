/**
 * Settings, Ask (phase 4, design §13.2), an admin's: whether people can ask questions of the pages they can read,
 * and which way the AI behind it goes on this box (lib/ai/status.ts). On by default where AI is set up; the switch
 * is kept while AI is off, so an admin can decide before it is connected.
 */
import { requirePageUser, viewerOf } from "@/lib/auth/require";
import { aiStatus, type AiStatus } from "@/lib/ai/status";
import { getDb } from "@/lib/db/client";
import { askOn } from "@/lib/suite/settings";
import { Card, Chip } from "@/packages/brand/react/controls";
import { setAskOnAction } from "@/app/(app)/settings/suite-actions";
import { CardBody, CardHeader } from "@/packages/brand/react/Card";
import { SettingSwitch } from "./SettingSwitch";
import { StateChip } from "@/components/StateChip";

export async function AskSettings() {
  const user = await requirePageUser();
  if (user.role !== "admin") return null;
  return <AskSettingsPanel ai={aiStatus()} on={await askOn(getDb(), viewerOf(user).organisationId)} />;
}

export function AskSettingsPanel({ ai, on }: { ai: AiStatus; on: boolean }) {
  const ready = ai.mode === "gateway";
  return (
    <section className="lib-section lib-measure" aria-labelledby="settings-ask">
      <Card>
        <CardHeader
          title={<span id="settings-ask">Ask</span>}
          aside={!ready ? <Chip tone="quiet">AI is off</Chip> : on ? <StateChip state="success">On</StateChip> : <Chip tone="quiet">Off</Chip>}
          subtitle="People ask a question in plain words and get an answer written from the pages they can open."
          ruled
        />
        <CardBody>
          <div className="lib-stack lib-setting-body">
            <SettingSwitch
              action={setAskOnAction}
              failed="Could not change whether people can ask."
              on={on}
              label="People can ask questions"
              description="Each sentence of an answer links to the passage it came from. A space's managers can keep their space out."
            />
            {!ready && <p className="fx-hint">{ai.offWords} The switch is kept for when AI is connected.</p>}
          </div>
        </CardBody>
      </Card>
    </section>
  );
}
