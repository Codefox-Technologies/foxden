import { Chip } from "@/packages/brand/react/controls";
import { SettingsSection } from "@/components/settings/Section";
import { Alert } from "@/packages/brand/react/Notice";
import { ServiceName } from "@/components/settings/ServiceName";
import { getDb } from "@/lib/db/client";
import { APP_STATE_WORDS, zernioSetup } from "@/lib/paid/apps";
import { ZERNIO_COPY } from "@/lib/paid/words";
import { checkZernioKeyAction, saveZernioKeyAction, useSocialZernioKeyAction } from "./ads-actions";
import { CheckZernioKey, UseSocialKey, ZernioKeyForm } from "./ZernioForms";
import "@/components/paid/paid.css";

const TONE = { not_set: "neutral", unchecked: "info", works: "success", refused: "danger" } as const;

const AD_PLATFORMS: ReadonlyArray<readonly [string, string]> = [
  ["google_ads", "Google Ads"],
  ["meta", "Meta"],
  ["linkedin", "LinkedIn"],
  ["microsoft", "Microsoft Advertising"],
];

/** The key is sealed and never shown again. */
export async function AdsKey() {
  const zernio = await zernioSetup(getDb());
  const set = zernio.state !== "not_set";
  return (
    <SettingsSection
      id="ads"
      title={<ServiceName service="zernio">Ad platforms</ServiceName>}
      description={ZERNIO_COPY.line}
      actions={
        <Chip size="sm" tone={TONE[zernio.state]}>
          {APP_STATE_WORDS[zernio.state]}
        </Chip>
      }
    >
      <div className="growth-stack">
        <p className="growth-measure">{ZERNIO_COPY.link}</p>
        <span className="growth-marks">
          {AD_PLATFORMS.map(([service, name]) => (
            <ServiceName key={service} service={service}>
              {name}
            </ServiceName>
          ))}
        </span>
        {zernio.state === "refused" ? (
          <Alert tone="danger" title="Zernio refused the key">
            {zernio.detail}
          </Alert>
        ) : null}
        {zernio.fromSocial ? <p className="growth-muted growth-measure">{ZERNIO_COPY.fromSocial}</p> : null}
        <ZernioKeyForm set={set} save={saveZernioKeyAction} />
        {zernio.socialHasKey && !zernio.fromSocial ? (
          <div className="growth-stack-tight">
            <p className="growth-muted growth-measure">
              {ZERNIO_COPY.socialOffer}
            </p>
            <UseSocialKey run={useSocialZernioKeyAction} />
          </div>
        ) : null}
        {set ? <CheckZernioKey run={checkZernioKeyAction} /> : null}
        <p className="growth-muted growth-measure">{ZERNIO_COPY.meter}</p>
        <p id="own" className="growth-muted growth-measure">
          {ZERNIO_COPY.own}
        </p>
      </div>
    </SettingsSection>
  );
}
