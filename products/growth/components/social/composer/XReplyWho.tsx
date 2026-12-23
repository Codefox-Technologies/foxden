"use client";

import { Select } from "@/packages/brand/react/controls";
import { Field } from "@/packages/brand/react/Form";
import type { NetworkOptions } from "@/lib/db/schema/social";
import { X_REPLIES, X_REPLY_WORDS, type XReplies } from "@/lib/social/networks/x";

/** Everyone unless the person chooses fewer. */
export function XReplyWho({ label, options, onChange }: { label: string; options: NetworkOptions; onChange: (next: NetworkOptions) => void }) {
  return (
    <Field label={`Who can reply on ${label}`}>
      <Select value={options.x?.replies ?? "everyone"} search={false} onChange={(e) => onChange({ ...options, x: { replies: e.currentTarget.value as XReplies } })}>
        {X_REPLIES.map((r) => (
          <option key={r} value={r}>
            {X_REPLY_WORDS[r]}
          </option>
        ))}
      </Select>
    </Field>
  );
}
