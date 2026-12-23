import type { ComponentProps } from "react";
import { Icon } from "@/packages/brand/react/icons";
import { MailThumb as Letter } from "@/components/moments/MailThumb";
import type { OutwardKind } from "@/lib/outward/types";

/**
 * Decorative: the row's words say what it is. Chassis colours only; the company's own brand is for what
 * its customers see.
 */

export function PhotoThumb({ src }: { src: string }) {
  // eslint-disable-next-line @next/next/no-img-element -- the image library's own address, any size
  return <img src={src} alt="" loading="lazy" decoding="async" />;
}

export function MailThumb({ subject }: { subject?: string | null }) {
  return (
    <span className="growth-thumb growth-thumb-mail" aria-hidden="true">
      <Letter subject={subject ?? ""} />
    </span>
  );
}

export function WordsThumb({ words }: { words?: string | null }) {
  return (
    <span className="growth-thumb growth-thumb-words" aria-hidden="true">
      {words ? <q>{words}</q> : <Icon name="file-text" size={20} />}
    </span>
  );
}

function FormThumb() {
  return (
    <span className="growth-thumb growth-thumb-form" aria-hidden="true">
      <span className="growth-thumb-paper">
        <i className="growth-thumb-field" />
        <i className="growth-thumb-field" />
        <i className="growth-thumb-button" />
      </span>
    </span>
  );
}

function FlowThumb() {
  return (
    <span className="growth-thumb growth-thumb-flow" aria-hidden="true">
      <svg viewBox="0 0 40 40">
        <path d="M20 12v5M20 21v3M10 28v-2a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v2" className="growth-thumb-line" />
        <rect x="9" y="5" width="22" height="7" rx="2" className="growth-thumb-box" />
        <rect x="9" y="5" width="3" height="7" rx="1" className="growth-thumb-ink" />
        <rect x="14" y="17" width="12" height="4" rx="2" className="growth-thumb-soft" />
        <rect x="3" y="28" width="14" height="7" rx="2" className="growth-thumb-box" />
        <rect x="23" y="28" width="14" height="7" rx="2" className="growth-thumb-box" />
      </svg>
    </span>
  );
}

function PageThumb() {
  return (
    <span className="growth-thumb growth-thumb-page" aria-hidden="true">
      <span className="growth-thumb-paper">
        <span className="growth-thumb-dots"><i /><i /><i /></span>
        <i className="growth-thumb-hero" />
        <i className="growth-thumb-bar" />
        <i className="growth-thumb-bar short" />
      </span>
    </span>
  );
}

function IconThumb({ name }: { name: ComponentProps<typeof Icon>["name"] }) {
  return (
    <span className="growth-thumb growth-thumb-icon" aria-hidden="true">
      <Icon name={name} size={22} />
    </span>
  );
}

/** `held` is a journey's people waiting to enter. */
export function AskThumb({ kind, picture, subject, words, held = false }: { kind: OutwardKind; picture?: string | null; subject?: string | null; words?: string | null; held?: boolean }) {
  if (picture) return <PhotoThumb src={picture} />;
  if (held) return <IconThumb name="users" />;
  switch (kind) {
    case "campaign":
      return <MailThumb subject={subject} />;
    case "form":
      return <FormThumb />;
    case "journey":
      return <FlowThumb />;
    case "page":
      return <PageThumb />;
    case "short_link":
      return <IconThumb name="link" />;
    case "post":
    case "reply":
    case "outreach_reply":
      return <WordsThumb words={words} />;
    case "blog_post":
      return <PageThumb />;
    default:
      return <IconThumb name={KIND_ICON[kind] ?? "file-text"} />;
  }
}

const KIND_ICON: Partial<Record<OutwardKind, ComponentProps<typeof Icon>["name"]>> = {
  guide: "book-open",
  site: "globe",
  site_tracking: "chart-column",
  ad_audience: "users",
  ad_conversion: "target",
  archive_entry: "archive",
  results_share: "share-2",
  results_report: "mail",
  score_rules: "gauge",
  sequence: "send",
  person_erase: "user-x",
};
