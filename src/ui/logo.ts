/* The mark of the page: a chart of three bars, and the tallest one is a llama. The bars have the colours of a request, in
 * the order in which it runs: first it is read, then written. Bars, neck, eye and jaw lie on whole pixels at 16 px. */
import { svg } from "./dom.ts";

const READING = "M0 24v-3a3 3 0 0 1 3-3h1.5v6z", WRITING = "M6 24v-7.5a3 3 0 0 1 3-3h1.5V24z", LLAMA = "M12 24V3a3 3 0 0 1 3-3v6h1.5V3a3 3 0 0 1 3-3v6a2.25 3 0 0 1 2.25 3A2.25 2.25 0 0 1 24 11.25V12a1.5 1.5 0 0 1-1.5 1.5h-3A1.5 1.5 0 0 0 18 15v9zM18 9v1.5h1.5V9z";
/** For the status bar: 18 px, with a pixel of air around the 16 it is drawn for. */
export const logo = (): SVGSVGElement => svg("svg", { class: "logo", viewBox: "-1.5 -1.5 27 27", width: 18, height: 18, "aria-hidden": "true" }, svg("path", { fill: "#e06c9f", d: READING }), svg("path", { fill: "#58a6ff", d: WRITING }), svg("path", { fill: "#e8edf4", d: LLAMA }));
/** For the tab of the browser: one colour, which tells how it goes. The page begins with the grey one, see index.html. */
export const tabIcon = (color: string): string => "data:image/svg+xml," + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path fill="${color}" d="${READING}${WRITING}${LLAMA}"/></svg>`);
