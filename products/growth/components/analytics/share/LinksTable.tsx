import NextLink from "next/link";
import { Chip } from "@/packages/brand/react/controls";
import { Link } from "@/packages/brand/react/Link";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { Table, TBody, Td, Th, THead, Tr } from "@/packages/brand/react/Table";
import { StateMark } from "@/components/moments/StateMark";
import type { User } from "@/lib/auth/session";
import { waitingWords } from "@/lib/outward/words";
import { shareDefaultsOf, type shareChoices } from "@/lib/results-share/choices";
import { decidesShare, shareAsked, shareWaits, type ShareView } from "@/lib/results-share/shares";
import { shareWhatWords, STATE_WORDS } from "@/lib/results-share/words";
import { dayWords } from "@/lib/time/words";
import { revokeShareAction, shareLinkAction, updateShareAction } from "./actions";
import { ShareRowActions } from "./ShareRowActions";

const TONE = { live: "success", waiting: "warning", ended: "neutral", revoked: "neutral" } as const;

export function LinksTable({ rows, choices, user }: { rows: readonly ShareView[]; choices: Awaited<ReturnType<typeof shareChoices>>; user: User }) {
  return (
    <Table caption="Shared links" embedded stack="line">
      <THead>
        <Tr>
          <Th>Link</Th>
          <Th>Ends</Th>
          <Th numeric>Views, 30 days</Th>
          <Th>Last viewed</Th>
          <Th>State</Th>
          <Th>
            <span className="fx-sr-only">Actions</span>
          </Th>
        </Tr>
      </THead>
      <TBody>
        {rows.map(({ share: s, views30 }) => {
          const waits = shareWaits(s);
          const live = s.state === "live" || s.state === "waiting";
          return (
            <Tr key={s.id} id={s.id}>
              <Td>
                <span className="growth-sharing-name">
                  <span>
                    {waits ? (
                      <Link asChild>
                        <NextLink href={`/review/results_share/${encodeURIComponent(s.id)}`}>{s.name}</NextLink>
                      </Link>
                    ) : (
                      s.name
                    )}
                  </span>
                  <span className="growth-muted">{`${shareWhatWords(s)}${s.passwordSetAt ? ", with a password" : ""}`}</span>
                </span>
              </Td>
              <Td label="Ends" className="growth-rv-nowrap">
                {s.endsAt ? <LocalTime at={s.endsAt} format="date" /> : "No end date"}
              </Td>
              <Td label="Views" numeric>
                {views30.toLocaleString("en-GB")}
              </Td>
              <Td label="Last viewed" className="growth-rv-nowrap">{s.lastViewedOn ? dayWords(s.lastViewedOn) : <span className="growth-muted">Never</span>}</Td>
              <Td label="State" className="growth-rv-nowrap">
                {waits ? <StateMark state="waiting" label={waitingWords(decidesShare(user, shareAsked(s)))} /> : <Chip tone={TONE[s.state]}>{STATE_WORDS[s.state]}</Chip>}
                {s.state === "revoked" && s.revokedAt ? (
                  <span className="growth-muted">
                    {" "}
                    <LocalTime at={s.revokedAt.toISOString()} format="relative" />
                  </span>
                ) : null}
              </Td>
              <Td end>
                <ShareRowActions
                  name={s.name}
                  live={live}
                  copy={shareLinkAction.bind(null, s.id)}
                  change={updateShareAction.bind(null, s.id, s.fingerprint)}
                  revoke={revokeShareAction.bind(null, s.id)}
                  defaults={shareDefaultsOf(s)}
                  hasPassword={!!s.passwordSetAt}
                  sites={choices.sites}
                  revenue={choices.revenue}
                  reports={choices.reports}
                />
              </Td>
            </Tr>
          );
        })}
      </TBody>
    </Table>
  );
}
