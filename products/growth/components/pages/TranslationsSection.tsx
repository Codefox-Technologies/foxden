import NextLink from "next/link";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { Chip } from "@/packages/brand/react/controls";
import { Link } from "@/packages/brand/react/Link";
import { StateMark } from "@/components/moments/StateMark";
import { Translate } from "@/components/languages/Translate";
import { SideSection } from "./SideSection";
import "@/components/languages/languages.css";

export interface TranslationRow {
  id: string;
  href: string;
  label: string;
  address: string | null;
  live: boolean;
  base: boolean;
  current: boolean;
  stale: boolean;
}

export function TranslationsSection({ what, rows, options, studio, run, rule }: { what: string; rows: TranslationRow[]; options: Array<{ code: string; label: string }>; studio: boolean; run: ((prev: ActionState, form: FormData) => Promise<ActionState>) | null; rule: string }) {
  const translate = run && options.length ? <Translate what={what} options={options} studio={studio} run={run} /> : null;
  return (
    <SideSection title="Translations" aside={rule}>
      {rows.length === 0 ? (
        <div className="growth-side-row">
          <p className="growth-muted growth-side-line">None yet.</p>
          {translate}
        </div>
      ) : (
        <ul className="growth-translations" aria-label="Translations">
          {rows.map((r) => (
            <li key={r.id} className="growth-translation-row">
              <span className="growth-stack-tight">
                <strong>
                  {r.current ? (
                    r.label
                  ) : (
                    <Link asChild>
                      <NextLink href={r.href}>{r.label}</NextLink>
                    </Link>
                  )}
                </strong>
                {r.address ? <span className="growth-muted">{r.address}</span> : null}
              </span>
              <span className="growth-actions">
                {r.base ? <Chip size="sm" tone="neutral">Base</Chip> : null}
                {r.stale ? (
                  <Chip size="sm" tone="warning">
                    Older than the base
                  </Chip>
                ) : null}
                <StateMark state={r.live ? "live" : "draft"} label={r.live ? "Live" : "Draft"} />
              </span>
            </li>
          ))}
        </ul>
      )}
      {rows.length && translate ? <div className="growth-side-row">{translate}</div> : null}
    </SideSection>
  );
}
