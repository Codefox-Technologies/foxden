import Link from "next/link";
import { buttonClass } from "@/packages/brand/react/controls";
import { EmptyState } from "@/packages/brand/react/feedback";

/** A form or a response that is not there, for somebody signed in: said inside the app, with the way back to the list. */
export default function NotFound() {
  return (
    <EmptyState
      moment="notFound"
      headingLevel={1}
      title="There is nothing at this address"
      hint="The form or response was deleted, or the link is cut short. Every form is in the list."
      action={<Link className={buttonClass({ variant: "primary" })} href="/forms">All forms</Link>}
    />
  );
}
