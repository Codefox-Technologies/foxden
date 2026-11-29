/**
 * Settings, Corsac (design §11.4, §14), a manager's: the service identity Library reaches
 * Corsac as (warned about when the key is a person's), the templates the organisation shares there (what a
 * room's signing step can be made from), and the webhook address and events to register in Corsac's
 * Settings, Webhooks. Never the key or the secret.
 */
import { requirePageUser } from "@/lib/auth/require";
import { corsacConnection, type CorsacConnectionView } from "@/lib/integrations/corsac/settings";
import { CopyField } from "@/packages/brand/react/copy";
import { Person } from "@/packages/brand/react/Avatar";
import { Chip } from "@/packages/brand/react/controls";
import styles from "./CorsacConnection.module.css";
import { StateChip } from "@/components/StateChip";
import { CardBody } from "@/packages/brand/react/Card";
import { Accordion } from "@/packages/brand/react/Navigation";
import { Alert } from "@/packages/brand/react/Notice";
import { SettingsCard } from "./SettingsCard";

/**
 * Connected to Foxden Admin (`adminProductsUrl`, Admin's Products page), Admin shows whether the two are connected,
 * so the card is drawn only when someone has a step to take: Vulpes has no key for Corsac, Corsac does not answer,
 * or the key is a person's (hidden whenever Admin was connected, so a fresh install gave no help).
 */
export async function CorsacConnection({ adminProductsUrl = null }: { adminProductsUrl?: string | null }) {
  const user = await requirePageUser();
  if (user.role !== "admin") return null;
  const view = await corsacConnection();
  if (adminProductsUrl && view.origin && !view.problem && view.identity?.kind === "agent") return null;
  return <CorsacConnectionPanel view={view} adminProductsUrl={adminProductsUrl} />;
}

export function CorsacConnectionPanel({ view, adminProductsUrl = null }: { view: CorsacConnectionView; adminProductsUrl?: string | null }) {
  return (
    <SettingsCard
      id="settings-corsac"
      title="Corsac"
      subtitle="A room can ask its visitors to sign a document in Corsac before they read on."
      aside={!view.origin ? <Chip tone="quiet">Not connected</Chip> : <StateChip state={view.problem ? "danger" : "success"}>{view.problem ? "Not answering" : "Connected"}</StateChip>}
      flush
    >
      <CardBody>
        <div className="lib-stack lib-setting-body">
          {!view.origin &&
            (adminProductsUrl ? (
              <p className="lib-lede">
                Corsac is not connected to Vulpes yet, so a room cannot ask for a signature. In Foxden Admin, open{" "}
                <a className="fx-link" href={adminProductsUrl}>Products</a> and choose Connect the products: Vulpes then works in Corsac as the company&apos;s own account.
              </p>
            ) : (
              <p className="lib-lede">Corsac is not connected to Vulpes yet, so a room cannot ask for a signature. Whoever looks after the server connects the two.</p>
            ))}
          {view.problem && <Alert tone="danger" size="sm" title="Corsac could not be reached">{view.problem}</Alert>}

          {view.identity && (
            <div className="lib-stack lib-tight lib-setting-body">
              <h3 className="lib-group-label">Vulpes signs in to Corsac as</h3>
              <span className={styles.who}>
                <Person name={view.identity.name} detail={view.identity.email} />
                <StateChip state={view.identity.kind === "agent" ? "success" : "attention"}>{view.identity.kind === "agent" ? "The company's own account" : "A person's account"}</StateChip>
              </span>
              {view.identity.kind !== "agent" && (
                <Alert tone="warning" size="sm" title="Documents depend on this person">
                  It stops working when they leave, and it reaches only the templates they made. Ask whoever looks after your server to use the company&apos;s own account in Corsac instead.
                </Alert>
              )}
            </div>
          )}

          {view.templates && (
            <div className="lib-stack lib-tight lib-setting-body">
              <h3 className="lib-group-label">Templates a room can ask for</h3>
              {view.templates.length ? (
                <ul className="lib-people" aria-label="Templates a room can ask for">
                  {view.templates.map((t) => (
                    <li key={t.id} className="lib-person-row">
                      <span className="lib-person-who">
                        <span className="lib-row-title">{t.title}</span>
                        <span className={styles.roles}>{t.roles.length ? `Signed by ${t.roles.map((r) => r.roleName).join(", ")}` : "No signers yet"}</span>
                      </span>
                      {t.testMode && <Chip tone="quiet">Test</Chip>}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="fx-hint">None yet. In Corsac, open a template&apos;s Sharing and share it with the whole company. It is then listed here.</p>
              )}
            </div>
          )}
        </div>
      </CardBody>
      {/* Set once, by whoever looks after the server: folded, with the address to copy. */}
      <Accordion
        flush
        items={[
          {
            value: "events",
            title: "Hear from Corsac the moment a document is signed",
            meta: view.eventsOn ? "On" : "Not set up",
            content: (
              <div className="lib-stack lib-setting-body">
                <p className="fx-hint">
                  {view.eventsOn ? "Corsac tells Vulpes at once." : "Until this is set up, Vulpes asks Corsac every few minutes, and whenever a visitor reaches a document, so signing still works."} To set
                  it up, add this address in Corsac under Settings, Webhooks, for the four document events (completed, voided, declined and expired), and give the secret Corsac shows to whoever looks after your server.
                </p>
                <CopyField value={view.webhookUrl} label="Address to add in Corsac" action="Copy" />
              </div>
            ),
          },
        ]}
      />
    </SettingsCard>
  );
}
