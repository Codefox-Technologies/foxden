/**
 * The last words of every mail-off notice a sender reads: how mail gets turned on. While Foxden Admin is connected
 * the Owner sets the server's sender there (Server, Connections), so the notice links to it; a Corsac running alone
 * has no such page, and the `foxden email` command is the way. `adminHref` comes from `mailSetupInAdmin()`.
 */
export default function MailOffHowTo({ adminHref }: { adminHref: string | null }) {
  return adminHref ? (
    <>
      The Owner turns mail on in Foxden Admin, under Server, Connections. <a href={adminHref}>Set up email in Foxden Admin</a>
    </>
  ) : (
    <>
      To have Corsac send mail, whoever runs this server runs <code>foxden email</code>.
    </>
  );
}
