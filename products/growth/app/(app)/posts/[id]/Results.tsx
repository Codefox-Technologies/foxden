import { NetworkMark } from "@/components/moments/NetworkMarks";
import { SectionHead } from "@/packages/brand/react/Frame";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { unreadWords } from "@/lib/social/figures";
import { NETWORKS } from "@/lib/social/networks";
import { SERVICES } from "@/lib/social/services";
import { BY_HAND } from "@/lib/social/words";
import type { PostView } from "@/lib/social/posts";
import { readPostResultsAction } from "./actions";
import { ReadAgain } from "./PostControls";

/**
 * A network that gives no figure says so instead of a zero; a read that failed keeps the last figures and says
 * when and why. Never a total across networks.
 */
export function Results({ post, now = new Date() }: { post: PostView; now?: Date }) {
  const published = post.targets.filter((t) => t.state === "published");
  if (!published.length) return null;
  return (
    <section className="growth-post-scheduled growth-post-results" aria-labelledby="growth-post-did-title">
      <SectionHead id="growth-post-did-title" title="What it did" aside="Each network's own figures, never added together." actions={<ReadAgain postId={post.id} read={readPostResultsAction} />} />
        <div className="growth-stack">
          {published.map((t) => {
            const network = NETWORKS[t.network];
            const account = post.accounts.find((a) => a.id === t.accountId);
            const throughService = t.route === "service";
            const profileOnLinkedIn = t.network === "linkedin" && account?.kind === "profile" && !throughService;
            const figures = t.figures ? network.limits.figures.filter((f) => t.figures![f] !== undefined) : [];
            return (
              <section key={t.accountId} className="growth-stack-tight" aria-label={`${network.label}, ${account?.handle ?? ""}`}>
                <strong className="growth-inline-mark">
                  <NetworkMark channel={t.network} size="sm" named={account?.networkLabel} /> {account?.networkLabel ?? network.label}, {account?.handle}
                </strong>
                {t.markedAt && !t.remoteId ? (
                  <p className="growth-muted">{BY_HAND.noFigures}</p>
                ) : profileOnLinkedIn ? (
                  <p className="growth-muted">{network.noFigures}</p>
                ) : figures.length ? (
                  <>
                    <p className="growth-post-figures">
                      {figures.map((f) => {
                        const n = t.figures![f]!;
                        const word = (network.figureWords[f]?.label ?? f).toLowerCase();
                        return (
                          <span key={f} title={network.figureWords[f]?.means}>
                            <strong>{n.toLocaleString("en-GB")}</strong> {n === 1 ? word.replace(/s$/, "") : word}
                          </span>
                        );
                      })}
                    </p>
                    <p className="growth-muted">
                      {throughService ? `As ${SERVICES[account?.service ?? "zernio"].name} reports ${network.label}'s figures,` : `As ${network.label} counted them`} <LocalTime at={t.figuresReadAt!} format="datetime" zone={false} />. {t.network === "linkedin" ? "" : network.noFigures}
                      {network.limits.keepFiguresDays ? ` ${network.label}'s figures are kept for a year, as ${network.label} asks.` : ""}
                    </p>
                  </>
                ) : (
                  <p className="growth-muted">
                    {unreadWords(t.figuresNextAt, now).words}
                    {unreadWords(t.figuresNextAt, now).at ? (
                      <>
                        {" "}
                        <LocalTime at={t.figuresNextAt!.toISOString()} format="datetime" zone={false} />.
                      </>
                    ) : null}
                  </p>
                )}
                {t.figuresError && t.figuresErrorAt ? (
                  <p className="growth-muted">
                    Could not read <LocalTime at={t.figuresErrorAt} format="datetime" zone={false} />: {t.figuresError}
                  </p>
                ) : null}
              </section>
            );
          })}
        </div>
    </section>
  );
}
