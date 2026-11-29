import { RecordNotFound } from "@/components/route-states";
import styles from "./quote.module.css";

/**
 * The most-pasted link in the app and the one with the least around it: the
 * quote document sits outside `(crm)` on purpose, so it has no sidebar, and it
 * had no `not-found.tsx` either — a dead quote id fell all the way to Next's
 * built-in "404 | This page could not be found", black on white, with nothing
 * on it to click. Whoever followed that link was stuck.
 *
 * A quote is only ever reached from its deal, so that is the way back. It
 * sits on the document's desk, in the sheet's column, with its title where the
 * toolbar is (Corwin): there is no shell gutter out here.
 */
export default function QuoteNotFound() {
  return (
    <div className={styles.desk}>
      <RecordNotFound
        className="mx-auto w-full max-w-[210mm] pt-3.5"
        title="No such quote"
        hint="It was deleted, or the link is wrong. Every quote is listed on the opportunity it belongs to, with the version that was actually sent."
        links={[
          { href: "/deals", label: "All opportunities" },
          { href: "/", label: "Overview" },
        ]}
      />
    </div>
  );
}
