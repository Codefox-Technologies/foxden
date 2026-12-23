/**
 * It breaks after its @, never inside a word; a word longer than its line still breaks
 * (`.growth-address`).
 */
export function Address({ email }: { email: string }) {
  const at = email.lastIndexOf("@");
  if (at < 0) return <span className="growth-address">{email}</span>;
  return (
    <span className="growth-address">
      {email.slice(0, at + 1)}
      <wbr />
      {email.slice(at + 1)}
    </span>
  );
}
