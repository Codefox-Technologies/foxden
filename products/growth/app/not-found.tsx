import { NotFound } from "@/packages/brand/react/Notice";

/** It says nothing of what is behind sign-in. */
export default function NotFoundPage() {
  return (
    <main className="fx-screen">
      <title>Nothing here</title>
      <section className="fx-card fx-screen-card">
        <NotFound title="There is nothing at this address" hint="The address may be mistyped, or what it led to is gone. If someone sent you the link, ask them for a new one." links={[{ href: "/", label: "Go home" }]} />
      </section>
    </main>
  );
}
