/**
 * `adminHref` comes from `mailSetupInAdmin()`. A Corsac running alone has no such page, so it names the
 * `foxden email` command.
 */
export default function MailOffHowTo({ adminHref }: { adminHref: string | null }) {
  return adminHref ? (
    <>
      The Owner turns mail on in Foxden Admin, under Server, Connections. <a href={adminHref}>Set up email in Foxden Admin</a>
    </>
  ) : (
    <>
      To have mail sent from here, whoever runs this server runs <code>foxden email</code>.
    </>
  );
}
