import type { ReactNode } from "react";

const PATHS = {
  tag: "M20.6 13.4 13.4 20.6a2 2 0 0 1-2.8 0L3 13V3h10l7.6 7.6a2 2 0 0 1 0 2.8ZM7.5 7.5h.01",
  grid: "M3 3h7v7H3zM14 3h7v7h-7zM14 14h7v7h-7zM3 14h7v7H3z",
  ruler: "M3 17 17 3l4 4L7 21zM8 12l2 2M11 9l2 2M14 6l2 2",
  cash: "M2 6h20v12H2zM12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6ZM6 12h.01M18 12h.01",
  check: "M20 6 9 17l-5-5",
  palette: "M12 3a9 9 0 1 0 0 18c1.1 0 1.5-.8 1.2-1.6-.4-1 .3-2.1 1.4-2.1H17a4 4 0 0 0 4-4C21 7 17 3 12 3ZM7.5 12h.01M9.5 8h.01M14.5 8h.01",
  camera: "M4 8h3l2-3h6l2 3h3v12H4zM12 11a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7Z",
  box: "M21 8 12 3 3 8v8l9 5 9-5zM3 8l9 5 9-5M12 13v8",
  hash: "M5 9h14M5 15h14M10 3 8 21M16 3l-2 18",
  image: "M3 4h18v16H3zM8 10a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3ZM21 16l-5-5-8 9",
  send: "M22 2 11 13M22 2l-7 20-4-9-9-4z",
  back: "M19 12H5M12 5l-7 7 7 7",
  plus: "M12 5v14M5 12h14",
  trash: "M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14M10 10v6M14 10v6",
  x: "M18 6 6 18M6 6l12 12",
  tick: "M20 6 9 17l-5-5",
  search: "M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14ZM21 21l-5-5",
  copy: "M9 9h11v11H9zM5 15V4h11",
  list: "M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01",
  warn: "M12 3 2 21h20zM12 10v5M12 18h.01",
  clock: "M12 7v5l3 2M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Z",
  pen: "M4 20h4L19 9l-4-4L4 16zM13.5 6.5l4 4",
} as const;

export type IconName = keyof typeof PATHS;

/** The old form's inline icon set: 20 px, stroke 2, round caps. `flip` mirrors it for the other direction. */
export function Icon({ name, flip }: { name: IconName; flip?: boolean }): ReactNode {
  return (
    <svg className={`ci-i${flip ? " ci-flip" : ""}`} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={PATHS[name]} />
    </svg>
  );
}
