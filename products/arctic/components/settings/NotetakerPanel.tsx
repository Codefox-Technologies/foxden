"use client";
import { usePlayground } from "@/components/Providers";
import { NotetakerAccounts } from "./NotetakerAccounts";
import { NotetakerFleet } from "./NotetakerFleet";
import { NotetakerIdentityPanel } from "./NotetakerIdentity";

export function NotetakerPanel() {
  // On the playground the name and picture are fixed; its operators keep the rest.
  const playground = usePlayground();
  return (
    <>
      {!playground && <NotetakerIdentityPanel />}
      <NotetakerAccounts />
      <NotetakerFleet />
    </>
  );
}
