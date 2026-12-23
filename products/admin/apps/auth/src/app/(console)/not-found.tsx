import { NotFound as MissingPage } from "@brand/react/Notice";

export const metadata = { title: "Not found" };

export default function ConsoleNotFound() {
  return <div className="admin-page"><MissingPage title="This page does not exist" hint="The address may be mistyped, or what it showed is no longer here." links={[{ href: "/", label: "Go to Home" }]} /></div>;
}
