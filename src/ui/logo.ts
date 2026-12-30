/* The mark of the page: a chart of three bars, and the tallest one is a llama. It has the colours of the flag of Ukraine:
 * the head is the blue half, all below it the yellow one. The blue is lighter than that of the flag, which is hard to see
 * on a dark page. Bars, neck, eye and jaw lie on whole pixels at 16 px. */
import { svg } from "./dom.ts";

const BLUE = "#1a75e0", YELLOW = "#ffd700";
/** The body goes on a little below the head, so that no gap shows between them at odd sizes. */
const BODY = "M0 24v-3a3 3 0 0 1 3-3h1.5v6zM6 24v-7.5a3 3 0 0 1 3-3h1.5V24zM12 24V13h7.5v.5A1.5 1.5 0 0 0 18 15v9z", HEAD = "M12 13.5V3a3 3 0 0 1 3-3v6h1.5V3a3 3 0 0 1 3-3v6a2.25 3 0 0 1 2.25 3A2.25 2.25 0 0 1 24 11.25V12a1.5 1.5 0 0 1-1.5 1.5zM18 9v1.5h1.5V9z";
/** For the status bar: 18 px, with a pixel of air around the 16 it is drawn for. */
export const logo = (): SVGSVGElement => svg("svg", { class: "logo", viewBox: "-1.5 -1.5 27 27", width: 18, height: 18, "aria-hidden": "true" }, svg("path", { fill: YELLOW, d: BODY }), svg("path", { fill: BLUE, d: HEAD }));
/** For the tab of the browser: one colour, which tells how it goes. The page begins with the grey one, see index.html. */
export const tabIcon = (color: string): string => "data:image/svg+xml," + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path fill="${color}" d="${BODY}${HEAD}"/></svg>`);
