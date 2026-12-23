"use client";

import { RouteError } from "@/packages/brand/react/Notice";
import { PageHead } from "@/components/shell/PageHead";

const TITLE = "This page could not load";

export default function SignedInError({ error, retry }: { error: Error & { digest?: string }; retry: () => void }) {
  return (
    <RouteError
      title={TITLE}
      head={<PageHead title={TITLE} composition="record" />}
      hint="Try again. If it happens again, report it with the reference below. Opening this page changed nothing."
      error={error}
      reset={retry}
      links={[{ href: "/", label: "Go home" }]}
    />
  );
}
