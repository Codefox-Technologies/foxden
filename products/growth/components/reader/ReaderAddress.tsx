/**
 * It breaks after its @ only, and the domain moves to the next line whole, so it is never split at a
 * hyphen. A domain longer than its line still breaks inside.
 */
export function ReaderAddress({ email }: { email: string }) {
  const at = email.lastIndexOf("@");
  return (
    <p className="growth-reader-address">
      For {at < 0 ? email : <>{email.slice(0, at + 1)}<wbr /><span className="growth-reader-domain">{email.slice(at + 1)}</span></>}
    </p>
  );
}
