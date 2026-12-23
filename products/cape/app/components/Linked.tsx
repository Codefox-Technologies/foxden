export default function Linked({ text }: { text: string }) {
  return <>{text.split(/(https:\/\/[^\s()]+)/).map((part, i) => i % 2 ? <a key={i} href={part} target="_blank" rel="noreferrer">{part}</a> : part)}</>;
}
