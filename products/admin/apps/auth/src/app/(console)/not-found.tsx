import { NotFound as MissingPage } from "@brand/react/Notice";

export const metadata = { title: "Not found" };

/**
 * An address under the console that leads nowhere (a product this server does not have, a person who was removed).
 * Drawn inside the console's own shell, so it is the console's page: a heading, one sentence and the way Home. The
 * public page (`app/not-found.tsx`) is for people who are not signed in, and brings a shell and words of its own.
 */
export default function ConsoleNotFound() {
  return <div className="admin-page"><MissingPage title="This page does not exist" hint="The address may be mistyped, or what it showed is no longer here." links={[{ href: "/", label: "Go to Home" }]} /></div>;
}
