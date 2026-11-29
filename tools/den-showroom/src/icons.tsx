/** Line icons for the showroom's own rail (24px grid, 1.75 stroke, like Rail.tsx's). */
const paths: Record<string, string[]> = {
  check: ["m5 12 4 4L19 6"],
  alert: ["M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z", "M12 8v4.5M12 16h.01"],
  clock: ["M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z", "M12 7v5l3 2"],
  identity: ["M12 3 4 7v6c0 4 3.5 7 8 8 4.5-1 8-4 8-8V7z"],
  frame: ["M3 4h18v16H3z", "M9 4v16"],
  colour: ["M12 3a9 9 0 1 0 0 18c1.2 0 2-.8 2-1.8 0-1.4-1.6-1.6-1.6-3 0-1 .8-1.7 1.8-1.7H17a4 4 0 0 0 4-4c0-4.2-4-7.5-9-7.5z"],
  marks: ["M4 20h16", "M6 16l4-10 4 10", "M7.5 12.5h5"],
  figures: ["M4 19V9", "M10 19V5", "M16 19v-7", "M22 19H2"],
  tiles: ["M4 4h7v7H4z", "M13 4h7v7h-7z", "M4 13h7v7H4z", "M13 13h7v7h-7z"],
  chips: ["M7 7h10a5 5 0 0 1 0 10H7A5 5 0 0 1 7 7z"],
  table: ["M3 5h18v14H3z", "M3 10h18", "M9 10v9"],
  machine: ["M4 7h16", "M4 12h10", "M4 17h13"],
  now: ["M12 3v18", "M8 3h8", "M3 12h6", "M15 12h6"],
  help: ["M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z", "M9.5 9a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .9-1 1.6V14", "M12 17.5h.01"],
  people: ["M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z", "M2 21a7 7 0 0 1 14 0", "M16 3.5a4 4 0 0 1 0 7.5", "M19 21a7 7 0 0 0-3-5.7"],
  kit: ["M4 6h16v4H4z", "M4 14h7v4H4z", "M14 14h6v4h-6z"],
  screens: ["M3 5h18v12H3z", "M8 21h8", "M12 17v4"],
  funnel: ["M3 5h18l-7 8v6l-4 2v-8z"],
};

export function Icon({ name, size = 18 }: { name: keyof typeof paths | string; size?: number }) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {(paths[name] ?? []).map((d) => (
        <path key={d} d={d} />
      ))}
    </svg>
  );
}
