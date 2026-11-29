"use client";
import { createContext, useContext } from "react";
import { SessionProvider } from "next-auth/react";
import { BASE_PATH } from "@codefox/shared/http/base-path";
import { ConfirmProvider } from "@brand/react/Dialog";
import { Toaster } from "@brand/react/Toaster";
import { UpdateBanner } from "@/components/UpdateBanner";
import { DEFAULT_BRAND, type BrandIdentity } from "@/lib/brand";
import type { AccountFace } from "@codefox/shared/contracts/people-profile.ts";
import { SETTINGS_IN_PRODUCT, type SettingsInAdmin } from "@codefox/shared/access";

const BrandContext = createContext<BrandIdentity>(DEFAULT_BRAND);

/**
 * What the client is told about the Foxden playground (lib/playground.ts),
 * resolved by the root layout per request: null on every other box.
 */
export interface PlaygroundClient {
  /** The shell's standing notice, with the retention in it. */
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

/**
 * Whether this viewer may see the controls that reach past their own
 * workspace (Install, Updates, the setup check, Connect). Always true off the
 * playground, so every existing admin check reads as it did.
 */
export function useInstallWide(): boolean {
  const playground = usePlayground();
  return !playground || playground.operator;
}

const AccountFaceContext = createContext<AccountFace | null>(null);

/**
 * The signed-in person's name, photo and profile link as Codefox Admin holds them (lib/people-profile.ts),
 * resolved by the root layout per request. Null before sign-in.
 */
export function useAccountFace(): AccountFace | null {
  return useContext(AccountFaceContext);
}

/**
 * Where the settings Codefox Admin manages live (lib/in-admin.ts), resolved by the root layout per request:
 * `inAdmin` is People and Company's addresses in Admin (null while Arctic keeps its own), `serverUrl` Admin's page
 * for the whole server while Admin is connected. A running-alone Arctic gets `SETTINGS_IN_PRODUCT` and null.
 */
export interface SettingsHomes {
  inAdmin: SettingsInAdmin;
  serverUrl: string | null;
}

const ALONE: SettingsHomes = { inAdmin: SETTINGS_IN_PRODUCT, serverUrl: null };
const SettingsHomesContext = createContext<SettingsHomes>(ALONE);

/** Where the settings Admin manages live, for the menu (`settingsMenu`). */
export function useSettingsHomes(): SettingsHomes {
  return useContext(SettingsHomesContext);
}

/**
 * The install's brand identity, resolved from server env by the root layout.
 * Client components read it from here rather than fetching, so a white-labelled
 * deployment never flashes the default name on first paint.
 */
export function useBrand(): BrandIdentity {
  return useContext(BrandContext);
}

/** Client-side wrapper so components can read the auth session via useSession(). */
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
  return (
    <BrandContext.Provider value={brand}>
      <PlaygroundContext.Provider value={playground}>
        <AccountFaceContext.Provider value={accountFace}>
          <SettingsHomesContext.Provider value={settingsHomes}>
          {/* Under a base path next-auth/react must call /meet/api/auth (its own navigations, which no fetch shim reaches). */}
          <SessionProvider {...(BASE_PATH ? { basePath: `${BASE_PATH}/api/auth` } : {})}>
            <ConfirmProvider>
              {children}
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
