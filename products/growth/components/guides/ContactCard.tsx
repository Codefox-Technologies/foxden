import { Chip } from "@/packages/brand/react/controls";
import { SectionHead } from "@/packages/brand/react/Frame";
import { List, ListItem } from "@/packages/brand/react/List";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { figure } from "@/lib/audience/words";
import { getDb } from "@/lib/db/client";
import { requestsForContact } from "@/lib/guides/requests";
import { GUIDE_REQUEST_STATE_WORDS } from "@/lib/guides/words";
import { GuideThumb } from "./GuideThumb";

/** A guide that comes with its newsletter signs them up only once they download it from its email. */
export async function GuidesContactCard({ contactId }: { contactId: string }) {
  const rows = await requestsForContact(getDb(), contactId);
  if (rows.length === 0) return null;
  return (
    <section className="growth-stack">
      <SectionHead title="Guides" aside="A guide with a newsletter signs them up once they download it from its email." />
        <List label="Guides they asked for">
          {rows.map((r) => (
            <ListItem
              key={r.id}
              href={`/guides/${r.guideId}?show=requests`}
              lead={r.cover ? <GuideThumb cover={r.cover} type={r.fileType} /> : undefined}
              title={r.guideTitle}
              sub={
                <>
                  Asked <LocalTime at={r.createdAt} format="date" />
                </>
              }
              trail={
                <span className="growth-chips">
                  {r.downloads ? (
                    <Chip size="sm" tone="success">
                      {r.downloads === 1 ? "Downloaded" : `Downloaded ${figure(r.downloads)} times`}
                    </Chip>
                  ) : (
                    <Chip size="sm" tone="quiet">
                      Not downloaded yet
                    </Chip>
                  )}
                  {r.state === "mailed" ? null : (
                    <Chip size="sm" tone={GUIDE_REQUEST_STATE_WORDS[r.state].tone}>
                      {GUIDE_REQUEST_STATE_WORDS[r.state].label}
                    </Chip>
                  )}
                </span>
              }
            />
          ))}
        </List>
    </section>
  );
}
