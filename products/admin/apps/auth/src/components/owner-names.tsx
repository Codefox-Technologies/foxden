export function OwnerNames({ owners }: { owners: ReadonlyArray<{ id: string; name: string | null; email: string }> }) {
  const shown = owners.slice(0, 3);
  return (
    <>
      {shown.map((owner, i) => (
        <span key={owner.id}>
          {i > 0 && (i === shown.length - 1 ? " or " : ", ")}
          <a className="fx-link" href={`mailto:${owner.email}`}>{owner.name ?? owner.email}</a>
        </span>
      ))}
    </>
  );
}
