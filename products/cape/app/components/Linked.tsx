/**
 * Text with each https:// address in it drawn as a link: a fix line that names a provider's own console page
 * (Twilio's geo permissions) is one click from it, and still reads whole as text — the screens keep one string per fix.
 */
export default function Linked({ text }: { text: string }) {
  return <>{text.split(/(https:\/\/[^\s()]+)/).map((part, i) => i % 2 ? <a key={i} href={part} target="_blank" rel="noreferrer">{part}</a> : part)}</>;
}
