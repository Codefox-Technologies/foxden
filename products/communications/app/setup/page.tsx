import { redirect } from "next/navigation";
import { sql } from "drizzle-orm";
import { FirstManagerForm } from "@/components/FirstManagerForm";
import { codefoxAuthConfig } from "@/lib/config";
import { getDatabase } from "@/lib/db/client";
import { CodefoxByline, ProductLockup } from "@/packages/brand/react/Lockup";
import { SignInScreen } from "@/packages/brand/react/SignInScreen";
export const dynamic = "force-dynamic";
export const metadata = { title: "Set up Culpeo" };

/** The password first boot, running alone: the setup link makes the first manager. Anything else goes to sign-in. */
export default async function Setup({ searchParams }: { searchParams: Promise<{ token?: string }> }) {
  const { token } = await searchParams;
  const anybody = await getDatabase().execute(sql`select 1 from users where kind = 'person' limit 1`);
  if (codefoxAuthConfig() || anybody.length > 0) redirect("/login");
  return (
    <SignInScreen
      brand={
        <>
          <ProductLockup app="communications" height={22} ground="light" className="brand-lockup" />
          <CodefoxByline ground="light" />
        </>
      }
      title="Set up Culpeo"
      intro="Make the first account. It can manage Culpeo: add inboxes, put the chat on your website and add your team."
      fox
    >
      <FirstManagerForm token={token} />
    </SignInScreen>
  );
}
