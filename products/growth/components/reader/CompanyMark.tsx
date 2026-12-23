export function CompanyMark({ company }: { company: { name: string; logoUrl: string | null } }) {
  return (
    <header className="growth-signup-brand">
      {company.logoUrl ? (
        // An https address Foxden Admin holds for the company; mail clients fetch the same one.
        // eslint-disable-next-line @next/next/no-img-element
        <img className="growth-signup-logo" src={company.logoUrl} alt={company.name} />
      ) : (
        <p className="growth-signup-company">
          <span className="growth-signup-initial" aria-hidden="true">
            {(company.name.trim()[0] ?? "").toUpperCase()}
          </span>
          {company.name}
        </p>
      )}
    </header>
  );
}
