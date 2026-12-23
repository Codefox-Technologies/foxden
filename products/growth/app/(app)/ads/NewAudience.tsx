import { AudienceEditor } from "@/components/paid/AudienceEditor";
import { editorChoices } from "@/components/paid/editor-data";
import { UrlDrawer } from "@/components/shell/UrlDrawer";
import { getDb } from "@/lib/db/client";
import { adsRule } from "@/lib/paid/permission";
import { RULE_WORDS } from "@/lib/paid/words";
import { createAudienceAction, previewAudienceAction } from "./actions";
import "@/components/paid/paid.css";

export async function NewAudience({ segmentId }: { segmentId: string }) {
  const [choices, rule] = await Promise.all([editorChoices(getDb()), adsRule(getDb(), "audiences")]);
  return (
    <UrlDrawer title="New audience" subtitle={`A segment kept in step with your ad accounts. ${RULE_WORDS[rule].sent}`} closeHref="/ads">
        <AudienceEditor
          audienceId={null}
          initial={{ name: "", segmentId: choices.segments.some((s) => s.id === segmentId) ? segmentId : "", kind: "people", accountIds: [], sendNames: true }}
          segments={choices.segments}
          accounts={choices.accounts}
          platformLines={choices.platformLines}
          story={null}
          save={createAudienceAction}
          preview={previewAudienceAction}
          saveLabel="Save the draft"
        />
    </UrlDrawer>
  );
}
