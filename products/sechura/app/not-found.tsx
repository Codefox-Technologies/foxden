import { Fox } from "@/packages/brand/react/Fox";

/** A client may be the one reading this, so it names no product and offers no way into the staff app. */
export default function RootNotFound() {
  return (
    <main className="fx-screen">
      <div className="fx-route-state">
        <div className="fx-route-body">
          <Fox moment="notFound" size={140} initiallyVisible className="fx-route-fox" />
          <h1 className="fx-route-title">Nothing here</h1>
          <p className="fx-route-hint">The link may be old, or it was typed wrong. Check it with whoever sent it.</p>
        </div>
      </div>
    </main>
  );
}
