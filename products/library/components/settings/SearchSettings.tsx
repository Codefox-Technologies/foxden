/**
 * Settings, Search (hybrid search, 0052; design §13.1), an admin's: whether search ranks pages by what they mean as
 * well as by their words, what it is waiting for when it cannot (the database's pgvector, an embedding model), how
 * far the vectors have got, and the embedder's last refusal. On by default where it can run; the switch is kept while
 * it cannot, so an admin can decide before it is ready.
 */
import { requirePageUser, viewerOf } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { HYBRID_SENDS_SCREEN, hybridStatus, type HybridStatus } from "@/lib/search/hybrid-settings";
import { Card, Chip } from "@/packages/brand/react/controls";
import { StateChip } from "@/components/StateChip";
import { setHybridOnAction } from "@/app/(app)/settings/search-actions";
import { CardBody, CardHeader } from "@/packages/brand/react/Card";
import { Accordion } from "@/packages/brand/react/Navigation";
import { SettingSwitch } from "./SettingSwitch";
import { formatDateTime } from "@codefox/shared/format";

export async function SearchSettings() {
  const user = await requirePageUser();
  if (user.role !== "admin") return null;
  return <SearchSettingsPanel status={await hybridStatus(getDb(), viewerOf(user).organisationId)} />;
}

const STATE_CHIP: Record<HybridStatus["state"], { label: string; on: boolean }> = {
  on: { label: "Words and meaning", on: true },
  off: { label: "Words only", on: false },
  "no-extension": { label: "Not ready yet", on: false },
  "no-embed-model": { label: "Waiting for AI", on: false },
};

const pages = (n: number) => `${n.toLocaleString("en-GB")} ${n === 1 ? "page" : "pages"}`;

export function SearchSettingsPanel({ status }: { status: HybridStatus }) {
  const chip = STATE_CHIP[status.state];
  const { embedded, pages: all } = status.progress;
  return (
    <section className="lib-section lib-measure" aria-labelledby="settings-search">
      <Card>
        <CardHeader
          title={<span id="settings-search">Search</span>}
          aside={chip.on ? <StateChip state="success">{chip.label}</StateChip> : <Chip tone="quiet">{chip.label}</Chip>}
          subtitle={status.words}
          ruled
        />
        <CardBody>
          <div className="lib-stack lib-setting-body">
            <SettingSwitch
              action={setHybridOnAction}
              failed="Could not change search by meaning."
              on={status.on}
              label="Search by meaning as well as by words"
              description="Finds a page that says the same thing in other words. Off, search ranks by words alone, and what was already prepared is kept."
              ask={{ title: "Search by meaning as well as by words?", message: HYBRID_SENDS_SCREEN, confirmLabel: "Switch on" }}
            />
            {status.state === "no-embed-model" && <p className="fx-hint">The switch is kept for when AI is ready.</p>}
            {status.state === "on" && all > 0 && (
              <p className="fx-hint" data-testid="hybrid-progress">
                {embedded >= all ? `All ${pages(all)} can be found by meaning.` : `${embedded.toLocaleString("en-GB")} of ${pages(all)} can be found by meaning${status.lastError ? "." : "; the rest are on their way, newest first."}`}
              </p>
            )}
            {/* A refusal saying Admin has nothing to embed with is the state above; any other is said, never by its code. */}
            {status.state === "on" && status.lastError && (
              <p className="fx-hint">
                Preparing pages last failed on {formatDateTime(status.lastError.at, { zone: true })}. If it keeps failing, whoever looks after the server can check AI in Foxden Admin.
              </p>
            )}
          </div>
        </CardBody>
        <Accordion
          flush
          items={[
            {
              value: "sends",
              title: "What it sends, and where",
              content: (
                <div className="lib-stack lib-setting-body">
                  <p className="fx-hint">Each page&apos;s text is sent to the AI once, and again only when it changes. A space&apos;s managers can keep their space out.</p>
                  <p className="fx-hint">{HYBRID_SENDS_SCREEN}</p>
                </div>
              ),
            },
          ]}
        />
      </Card>
    </section>
  );
}
