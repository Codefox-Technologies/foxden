import NextLink from "next/link";
import { Chip } from "@/packages/brand/react/controls";
import { SectionHead } from "@/packages/brand/react/Frame";
import { Link } from "@/packages/brand/react/Link";
import { BAND_WORDS, SPAM_NOTE, type SpamFix, type SpamResult } from "@/lib/delivery/spam/rules";

type FixAt = Partial<Record<SpamFix, { href: string; label: string }>>;

export interface SpamCardVersion {
  label: string;
  result: SpamResult | null;
  fixAt: FixAt;
}

/**
 * It advises; it never stops a send. The head's band is the worst version's. The score stays with the
 * tools (`check_campaign`): a person reads the band and what to fix, not points.
 */
export function SpamCard({ result, fixAt, versions }: { result: SpamResult | null; fixAt: FixAt; versions?: readonly SpamCardVersion[] }) {
  const headline = versions?.length ? versions.reduce<SpamResult | null>((worst, v) => (v.result && (!worst || v.result.score > worst.score) ? v.result : worst), null) : result;
  const band = headline ? BAND_WORDS[headline.band] : null;
  return (
    <section className="growth-stack">
      <SectionHead
        title="Spam check"
        aside={
          band ? (
            <Chip size="sm" tone={band.tone}>
              {band.label}
            </Chip>
          ) : undefined
        }
      />
      {versions?.length ? (
        versions.map((v) => {
          const vb = v.result ? BAND_WORDS[v.result.band] : null;
          return (
            <div key={v.label} className="growth-stack-tight">
              <div className="growth-actions">
                <strong>{v.label}</strong>
                {vb ? (
                  <Chip size="sm" tone={vb.tone}>
                    {vb.label}
                  </Chip>
                ) : null}
              </div>
              <Findings result={v.result} fixAt={v.fixAt} />
            </div>
          );
        })
      ) : (
        <Findings result={result} fixAt={fixAt} />
      )}
      <div className="growth-muted">Advice only: it never stops a send. {SPAM_NOTE}</div>
    </section>
  );
}

function Findings({ result, fixAt }: { result: SpamResult | null; fixAt: FixAt }) {
  if (!result) return <div className="growth-muted">The design cannot be read yet, so it cannot be checked.</div>;
  if (!result.findings.length) return <div className="growth-muted">Nothing in the email itself is likely to count against it.</div>;
  return (
    <ul className="growth-notes">
      {result.findings.map((f) => {
        const at = fixAt[f.fix];
        return (
          <li key={`${f.rule}:${f.words}`}>
            {f.words}
            {at ? (
              <>
                {" "}
                <Link asChild>
                  <NextLink href={at.href}>{at.label}</NextLink>
                </Link>
              </>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}
