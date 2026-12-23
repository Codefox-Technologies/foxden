import { ActionForm } from "@/components/shell/answers";
import { SubmitButton } from "@/packages/brand/react/ActionForm";
import { buttonClass, Chip } from "@/packages/brand/react/controls";
import { Facts } from "@/packages/brand/react/Frame";
import { Link } from "@/packages/brand/react/Link";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { SuiteHead } from "@/packages/brand/react/SuiteHead";
import { Alert } from "@/packages/brand/react/Notice";
import { SettingsSection } from "@/components/settings/Section";
import { figure } from "@/lib/audience/words";
import { HEAD } from "@/lib/brand/head";
import { getDb } from "@/lib/db/client";
import { fennecLinkView } from "@/lib/fennec/link";
import { CROSSES_TO_FENNEC, LINK_COPY } from "@/lib/fennec/words";
import { dealsState } from "@/lib/revenue/deals";
import { DEALS_COPY } from "@/lib/revenue/words";
import { serverSetupUrl } from "@/lib/settings/workspace";
import { readFennecAgainAction } from "../fennec/actions";

/** The link itself is the server's to make, for both apps at once. */
export async function Fennec() {
  const link = await fennecLinkView(getDb());
  const setup = serverSetupUrl();
  if (!link.linked) {
    return (
      <SettingsSection
        id="fennec"
        title={<Name />}
        description={LINK_COPY.alone}
        actions={
          setup ? (
            <a className={buttonClass({ variant: "secondary", size: "sm" })} href={new URL("/server/connections#links", setup).toString()} target="_blank" rel="noopener noreferrer">
              Link it in Foxden Admin
            </a>
          ) : (
            <Chip tone="quiet">Not linked</Chip>
          )
        }
      />
    );
  }
  const deals = await dealsState(getDb());
  return (
    <SettingsSection
      id="fennec"
      title={<Name />}
      description={link.words}
      actions={
        <>
          <Chip tone={link.fresh ? "success" : link.error ? "warning" : "info"}>{link.fresh ? "Up to date" : link.firstReadDone ? "Linked" : "First read"}</Chip>
          <ActionForm action={readFennecAgainAction}>
            <SubmitButton className={buttonClass({ variant: "secondary", size: "sm" })} pendingLabel="Asking…">
              Read again now
            </SubmitButton>
          </ActionForm>
        </>
      }
    >
      <div className="growth-stack">
        <Facts
          items={[
            { label: "Contacts", value: `${figure(link.contacts)}${link.archived ? `, ${figure(link.archived)} of them archived` : ""}` },
            { label: "Contacts read", value: link.lastRead ? <LocalTime at={link.lastRead} format="relative" /> : "Not yet" },
            { label: "Deals", value: deals.readAt ? DEALS_COPY.read(deals.deals, deals.won) : "Not read yet" },
            ...(link.practice || !link.fennecUrl
              ? []
              : [
                  {
                    label: "Address",
                    value: (
                      <Link href={link.fennecUrl} external>
                        {link.fennecUrl}
                      </Link>
                    ),
                  },
                ]),
          ]}
        />
        {link.error ? (
          <Alert tone="warning" title="The last read did not finish" live="off">
            {link.error} {HEAD.name} tries again every few minutes. An email waits for Fennec to answer before it goes.
          </Alert>
        ) : null}
        {deals.trouble ? (
          <Alert tone="warning" title="Fennec's deals were not read" live="off">
            {deals.trouble}
          </Alert>
        ) : null}
        <p className="growth-muted growth-measure">{CROSSES_TO_FENNEC}</p>
      </div>
    </SettingsSection>
  );
}

const Name = () => (
  <span className="growth-titled">
    <SuiteHead app="fennec" size={20} />
    Fennec
  </span>
);
