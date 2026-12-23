"use client";
import { Suspense } from "react";
import { useSearchParams } from "next/navigation";
import { SecretGate } from "@/components/secret/SecretGate";
import { SecretMeetingsList } from "@/components/secret/SecretMeetingsList";
import { SecretMeetingView } from "@/components/secret/SecretMeetingView";
import { SecretVaultSettings } from "@/components/secret/SecretVaultSettings";

function SecretPage() {
  const id = useSearchParams().get("m");
  return (
    <main className="flex min-h-0 w-full flex-1 flex-col overflow-y-auto px-4 py-5 sm:px-6 sm:py-8 lg:px-10">
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-5">
        <SecretGate>
          {id ? (
            <SecretMeetingView id={id} />
          ) : (
            <>
              <SecretMeetingsList />
              <SecretVaultSettings />
            </>
          )}
        </SecretGate>
      </div>
    </main>
  );
}

export default function Page() {
  return (
    <Suspense fallback={null}>
      <SecretPage />
    </Suspense>
  );
}
