// Watching's marks, drawn like components/icons.tsx's (24-unit box, 1.75 stroke), kept here so no other
// stream's icons file is touched.
const svg = { viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.75, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true } as const;

/**
 * Watch's own mark, a ringing bell, its body filled while watching: watching is being told when it changes, and the
 * eye is a room's Preview (one meaning per mark, den canon v9 §6).
 */
export const WatchIcon = ({ size = 16, on = false }: { size?: number; on?: boolean }) => (
  <svg {...svg} width={size} height={size}>
    <path d="M3.262 15.326A1 1 0 0 0 4 17h16a1 1 0 0 0 .74-1.673C19.41 13.956 18 12.499 18 8A6 6 0 0 0 6 8c0 4.499-1.411 5.956-2.738 7.326" fill={on ? "currentColor" : "none"} />
    <path d="M10.268 21a2 2 0 0 0 3.464 0" />
    <path d="M22 8c0-2.3-.8-4.3-2-6" />
    <path d="M4 2C2.8 3.7 2 5.7 2 8" />
  </svg>
);

export const CheckIcon = ({ size = 16 }: { size?: number }) => (
  <svg {...svg} width={size} height={size}>
    <path d="M20 6 9 17l-5-5" />
  </svg>
);
