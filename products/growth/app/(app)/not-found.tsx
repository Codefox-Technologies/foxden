"use client";

import { NotFound } from "@/packages/brand/react/Notice";
import { PageHead } from "@/components/shell/PageHead";
import { routeOf } from "@/components/shell/loading-shapes";
import { usePageFrame } from "@/components/shell/page-frame";

const TITLE = "There is nothing at this address";
const HOME = { href: "/", label: "Go home" };

/**
 * One answer for a record that does not exist and one the reader cannot open, so the two cannot be told apart.
 * It leads back to the nearest list in the trail, never a record above it, which may be gone too.
 */
export default function SignedInNotFound() {
  const list = usePageFrame().crumbs.slice(0, -1).findLast((crumb) => crumb.href && !routeOf(crumb.href)?.includes("["));
  return (
    <>
      <title>Nothing here</title>
      <NotFound
        title={TITLE}
        head={<PageHead title={TITLE} composition="record" />}
        hint="It may have been erased, the address may be mistyped, or it is not yours to open."
        links={list?.href ? [{ href: list.href, label: `Back to ${list.label}` }, HOME] : [HOME]}
      />
    </>
  );
}
