import { RecordNotFound } from "@/components/route-states";
import styles from "./quote.module.css";

/** The quote document sits outside `(crm)`, so it has no sidebar and needs its own way back. */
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
