import Link from "next/link";
import { Button } from "@/packages/brand/react/controls";
import { EmptyState } from "@/packages/brand/react/feedback";
import { SearchInput } from "@/packages/brand/react/inputs";

/**
 * What a dead address says (§7.5: one answer for a page that does not exist and one the reader cannot open, so the
 * two cannot be told apart), as the screen's own heading, with the ways on: a member searches for it right here or
 * goes home; anyone else is shown the way to sign in.
 */
export function NotFoundBody({ member }: { member: boolean }) {
  return (
    <EmptyState
      bare
      moment="notFound"
      headingLevel={1}
      title="There is nothing at this address"
      hint={
        member
          ? "The page may have been moved or put in the trash, or it was never shared with you. If someone sent you the link, ask them to share the page."
          : "The address may be mistyped, or what it led to is gone. If it is a page in your library, sign in to open it."
      }
      action={
        member ? (
          <div className="lib-not-found-ways">
            <form action="/search" role="search" className="lib-home-search">
              <SearchInput name="q" aria-label="Search every page you can open" placeholder="Search for it by any words in it" clearable={false} />
              <Button type="submit" variant="primary">Search</Button>
            </form>
            <Link className="fx-btn" href="/">Go home</Link>
          </div>
        ) : (
          <Link className="fx-btn fx-btn-primary" href="/login">Go to sign in</Link>
        )
      }
    />
  );
}
