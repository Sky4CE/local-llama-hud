/* Drawn with one pen: 16 × 16, lines only. */
import { svg } from "./dom.ts";

const PATHS = {
  large: "M9.5 2.5h4v4M13.5 2.5 9 7M6.5 13.5h-4v-4M2.5 13.5 7 9",
  close: "m4 4 8 8M12 4l-8 8",
  bell: "M8 2a3.6 3.6 0 0 0-3.6 3.6c0 3.6-1.4 4.6-1.4 5.4h10c0-.8-1.4-1.8-1.4-5.4A3.6 3.6 0 0 0 8 2ZM6.7 13.2a1.4 1.4 0 0 0 2.6 0",
  pin: "M8 14V9.5M5 2.5h6L10.2 7l1.8 2.5H4L5.8 7Z",
  small: "M2.5 3.5h11v9h-11zM8.5 8.5h5v4h-5z",
  sound: "M2.5 6.2v3.6h2.4L8.5 13V3L4.9 6.2ZM11 6a3 3 0 0 1 0 4M12.8 4.2a5.4 5.4 0 0 1 0 7.6",
  mute: "M2.5 6.2v3.6h2.4L8.5 13V3L4.9 6.2ZM11 6.3l3 3.4M14 6.3l-3 3.4",
  spark: "M8 1.8 9.4 6.6 14.2 8 9.4 9.4 8 14.2 6.6 9.4 1.8 8 6.6 6.6Z",
  help: "M5.8 6a2.2 2.2 0 1 1 3 2.05c-.6.24-.8.6-.8 1.35M8 12.2v.1",
  focus: "M2.5 6V2.5H6M10 2.5h3.5V6M13.5 10v3.5H10M6 13.5H2.5V10",
  pause: "M5.5 3.5v9M10.5 3.5v9",
  play: "M5 3.2v9.6L12.6 8Z",
  cube: "M8 1.8 13.5 5v6L8 14.2 2.5 11V5ZM2.5 5 8 8.2 13.5 5M8 8.2v6",
  open: "m6 3.5 4.5 4.5L6 12.5",
  send: "M8 13V3.5M4 7.2l4-4 4 4",
  stop: "M4.5 4.5h7v7h-7z",
  gear: "M2.5 5h6M11.5 5h2M2.5 11h2M7.5 11h6M10 3.4v3.2M6 9.4v3.2",
  clear: "M3 4.5h10M6.2 4.5v-2h3.6v2M4.4 4.5l.6 9h6l.6-9",
  copy: "M5.5 5.5h8v8h-8zM3.5 10.5h-1v-8h8v1",
  back: "M10 3.5 5.5 8l4.5 4.5",
  live: "M8 8h.01M5.2 5.2a4 4 0 0 0 0 5.6M10.8 5.2a4 4 0 0 1 0 5.6M3 3a7 7 0 0 0 0 10M13 3a7 7 0 0 1 0 10",
  warn: "M8 2.5 14.2 13H1.8ZM8 6.6v3M8 11.4v.1",
} as const;
export type IconName = keyof typeof PATHS;
export const icon = (name: IconName, size = 16): SVGSVGElement => svg("svg", { class: "icon", viewBox: "0 0 16 16", width: size, height: size, "aria-hidden": "true" }, svg("path", { d: PATHS[name] }));
