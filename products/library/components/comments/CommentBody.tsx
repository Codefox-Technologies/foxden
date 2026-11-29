/**
 * A comment as it is read (design §6.8): its text as written, line breaks kept, and each mention drawn as
 * the person's name. Never read as HTML or markdown, so nothing in a comment can change the page around it.
 */
import { Fragment } from "react";
import { bodyParts } from "@/lib/comments/mentions";

export function CommentBody({ body }: { body: string }) {
  return (
    <div className="lib-comment-body">
      {bodyParts(body).map((part, i) =>
        "mention" in part ? (
          <span key={i} className="lib-mention" title={part.mention.email}>
            @{part.mention.name}
          </span>
        ) : (
          <Fragment key={i}>{part.text}</Fragment>
        ),
      )}
    </div>
  );
}
