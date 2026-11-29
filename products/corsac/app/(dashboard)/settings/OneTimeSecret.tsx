"use client";

import { CodeBlock } from "@/packages/brand/react/CodeBlock";
import { Alert } from "@/packages/brand/react/Notice";

/**
 * A secret the server hands over once (an API key, a webhook's signing
 * secret): the library's code block, whose Copy is the way to take it, in a
 * success notice that says it will not be shown again. The notice is the page's
 * one `status`, which the e2e reads the key from.
 */
export default function OneTimeSecret({ title, label, secret }: { title: string; label: string; secret: string }) {
  return (
    <Alert tone="success" title={title}>
      <p>Copy it now. It is shown once and cannot be recovered; if it is lost, make a new one.</p>
      <CodeBlock label={label} code={secret} wrap />
    </Alert>
  );
}
