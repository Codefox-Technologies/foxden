import NextLink from "next/link";
import type { ReactNode } from "react";
import { Link } from "@/packages/brand/react/Link";

export function InLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <Link asChild>
      <NextLink href={href}>{children}</NextLink>
    </Link>
  );
}
