// A template's mark (design §7.2), drawn like components/icons.tsx draws the rest (24-unit box, 1.75 stroke);
// kept beside templates' own components so no other stream's icon file changes for it.
export const TemplateIcon = ({ size = 16 }: { size?: number }) => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" aria-hidden width={size} height={size}>
    <rect width="18" height="7" x="3" y="3" rx="1" />
    <rect width="9" height="7" x="3" y="14" rx="1" />
    <rect width="5" height="7" x="16" y="14" rx="1" />
  </svg>
);
