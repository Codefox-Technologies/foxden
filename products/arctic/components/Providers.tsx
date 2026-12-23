"use client";
import { createContext, useContext } from "react";
import { usePathname } from "next/navigation";
import { SessionProvider } from "next-auth/react";
import { BASE_PATH } from "@codefox/shared/http/base-path";
import { ConfirmProvider } from "@brand/react/Dialog";
import { Toaster } from "@brand/react/Toaster";
import { TabCaptureBar } from "@/components/tab-capture/TabCaptureBar";
import { SecretCaptureBar } from "@/components/secret/SecretCaptureBar";
import { UpdateBanner } from "@/components/UpdateBanner";
import { isGuestPage } from "@/lib/guest-pages";
import { DEFAULT_BRAND, type BrandIdentity } from "@/lib/brand";
import type { AccountFace } from "@codefox/shared/contracts/people-profile.ts";
import { SETTINGS_IN_PRODUCT, type SettingsInAdmin } from "@codefox/shared/access";

const BrandContext = createContext<BrandIdentity>(DEFAULT_BRAND);

/** Null on every box that is not the playground. */
export interface PlaygroundClient {
  notice: string;
  maxMeetingMinutes: number;
  /** Whether this viewer is one of the box's operators (`ADMIN_EMAILS`), who keep its install-wide controls. */
  operator: boolean;
}

const PlaygroundContext = createContext<PlaygroundClient | null>(null);

/** The playground, or null when this box is not one. */
export function usePlayground(): PlaygroundClient | null {
  return useContext(PlaygroundContext);
}

/** Whether this viewer may see controls that reach past their own workspace. Always true off the playground. */
export function useInstallWide(): boolean {
  const playground = usePlayground();
  return !playground || playground.operator;
}

const AccountFaceContext = createContext<AccountFace | null>(null);

/** As Codefox Admin holds it. Null before sign-in. */
export function useAccountFace(): AccountFace | null {
  return useContext(AccountFaceContext);
}

/**
 * `inAdmin`: Admin's addresses for People and Company, null while Arctic keeps its own. `serverUrl`: Admin's
 * server page, null while Admin is not connected.
 */
export interface SettingsHomes {
  inAdmin: SettingsInAdmin;
  serverUrl: string | null;
}

const ALONE: SettingsHomes = { inAdmin: SETTINGS_IN_PRODUCT, serverUrl: null };
const SettingsHomesContext = createContext<SettingsHomes>(ALONE);

export function useSettingsHomes(): SettingsHomes {
  return useContext(SettingsHomesContext);
}

/**
 * Only for the suite's Owner, null for everyone else: a notice must not offer a door that is shut to its
 * reader.
 */
export function useServerSetup(): string | null {
  const { serverUrl } = useSettingsHomes();
  return useAccountFace()?.owner === true ? serverUrl : null;
}

/** Resolved on the server, so a renamed install never flashes the default name. */
export function useBrand(): BrandIdentity {
  return useContext(BrandContext);
}

export function Providers({
  children,
  brand = DEFAULT_BRAND,
  playground = null,
  accountFace = null,
  settingsHomes = ALONE,
}: {
  children: React.ReactNode;
  brand?: BrandIdentity;
  playground?: PlaygroundClient | null;
  accountFace?: AccountFace | null;
  settingsHomes?: SettingsHomes;
}) {
  // A guest has no session: asking for one answers 401 and logs an error in their browser.
  const guest = isGuestPage(usePathname() ?? "/");
  return (
    <BrandContext.Provider value={brand}>
      <PlaygroundContext.Provider value={playground}>
        <AccountFaceContext.Provider value={accountFace}>
          <SettingsHomesContext.Provider value={settingsHomes}>
          {/* Under a base path next-auth/react must call /meet/api/auth (its own navigations, which no fetch shim reaches). */}
          <SessionProvider {...(guest ? { session: null, refetchOnWindowFocus: false } : {})} {...(BASE_PATH ? { basePath: `${BASE_PATH}/api/auth` } : {})}>
            <ConfirmProvider>
              {children}
              <TabCaptureBar />
              <SecretCaptureBar />
              <UpdateBanner />
              <Toaster />
            </ConfirmProvider>
          </SessionProvider>
          </SettingsHomesContext.Provider>
        </AccountFaceContext.Provider>
      </PlaygroundContext.Provider>
    </BrandContext.Provider>
  );
}
