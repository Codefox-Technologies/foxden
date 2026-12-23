import type { ReactNode } from "react";
import { Icon } from "@/packages/brand/react/icons";
import type { ReaderCompany } from "@/lib/campaigns/reader";
import { readerStyle } from "@/lib/campaigns/reader-look";
import { CompanyMark } from "./CompanyMark";
import "./reader.css";

export const readerFoot = (company: { name: string }) => `This page is ${company.name}'s, for the emails they send you. It never asks for a password or a payment.`;

/**
 * No rail, no sign-in, no app chrome, and the company's colour in every accent role: it is the company's
 * page, not the app's. Only a page that asks the reader for something passes `foot`.
 */
export function ReaderFrame({
  company,
  title,
  intro,
  mark,
  foot,
  embed = false,
  children,
}: {
  company: ReaderCompany;
  title: string;
  intro?: ReactNode;
  mark?: "check" | "mail";
  foot?: string;
  /** In a frame on the company's own site: no page ground and no shadow. */
  embed?: boolean;
  children?: ReactNode;
}) {
  return (
    <main className="growth-signup growth-reader-page" data-embed={embed || undefined} style={readerStyle(company.accent)}>
      <section className="growth-signup-card" data-embed={embed || undefined}>
        <CompanyMark company={company} />
        <div className="growth-signup-done">
          {mark ? (
            <span className="growth-signup-mark" aria-hidden="true">
              <Icon name={mark} size={24} />
            </span>
          ) : null}
          <h1 className="growth-signup-title">{title}</h1>
          {intro ? <p className="growth-signup-intro">{intro}</p> : null}
        </div>
        {children}
        {foot ? <p className="growth-signup-foot">{foot}</p> : null}
      </section>
    </main>
  );
}
