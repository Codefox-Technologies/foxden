import { SegmentedLinks } from "@/packages/brand/react/SegmentedLinks";
import { INBOX_COPY } from "@/lib/listening/inbox-words";

export type Which = "open" | "mine" | "done" | "dismissed" | "heard";
const HREF: Readonly<Record<Which, string>> = { open: "/inbox", mine: "/inbox?who=me", done: "/inbox?status=done", dismissed: "/inbox?status=dismissed", heard: "/inbox?status=heard" };

export function WhichItems({ value }: { value: Which }) {
  return (
    <SegmentedLinks
      label="Which items"
      size="sm"
      className="growth-inbox-which"
      value={value}
      href={(v) => HREF[v as Which]}
      options={[
        { value: "open", label: INBOX_COPY.open },
        { value: "mine", label: INBOX_COPY.mine },
        { value: "done", label: INBOX_COPY.done },
        { value: "dismissed", label: INBOX_COPY.dismissed },
        { value: "heard", label: INBOX_COPY.everything },
      ]}
    />
  );
}
