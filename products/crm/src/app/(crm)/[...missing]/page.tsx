import { notFound } from "next/navigation";

/** Any address inside the CRM that is not a screen, so it gets the not-found in the shell, after sign-in. */
export default function CrmMissingPage(): never {
  notFound();
}
