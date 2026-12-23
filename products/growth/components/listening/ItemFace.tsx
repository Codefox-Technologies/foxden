import { Icon } from "@/packages/brand/react/icons";
import { Face } from "@/packages/brand/react/Marks";
import { hasServiceMark, ServiceMark } from "@/packages/brand/react/ServiceMark";
import "./inbox.css";

/** A stored source id whose mark the library keeps under another key. */
const MARK_OF: Record<string, string> = { hacker_news: "hackernews", feeds: "rss" };

const PX = { sm: 12, md: 14, row: 16 } as const;

export function SourceMark({ source, network, size = "sm" }: { source: string; network: string | null; size?: keyof typeof PX }) {
  const own = MARK_OF[source] ?? source;
  const service = network && hasServiceMark(network) ? network : hasServiceMark(own) ? own : null;
  if (service) {
    return (
      <span className="growth-inbox-source-icon" data-size={size}>
        <ServiceMark service={service} size={PX[size]} />
      </span>
    );
  }
  const icon = source === "email" ? "mail" : source === "news" ? "globe" : source.startsWith("provider:") ? "plug" : "globe";
  return (
    <span className="growth-inbox-source-icon" data-size={size}>
      <Icon name={icon} size={PX[size]} aria-hidden="true" />
    </span>
  );
}

export function SourceName({ source, network, label }: { source: string; network: string | null; label: string }) {
  return (
    <span className="growth-inbox-source">
      <SourceMark source={source} network={network} size="row" />
      {label}
    </span>
  );
}

export function ItemFace({ who, person, hueKey, picture }: { who: string; person: boolean; hueKey: string; source?: string; network?: string | null; picture?: string | null }) {
  // The column is always who wrote it; a comment on the company's own post wears that post's picture at
  // the face's corner.
  return (
    <span className="growth-inbox-face" data-post={picture ? "" : undefined}>
      <Face name={who.replace(/^@/, "")} kind={person ? "person" : "company"} hueKey={hueKey} />
      {picture ? (
        <span className="growth-inbox-post">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={picture} alt="" loading="lazy" decoding="async" />
        </span>
      ) : null}
    </span>
  );
}
