# Local Llama HUD: decisions

Rework of 30 December 2026. What the page has to keep to:

- small gaps, no padding at the sides, compact tiles
- a status bar at the bottom of the window, always there and lower than a header: the server, events, pins, the periods, the switches. Nothing above the charts
- the speed of generation is the largest figure and always in the same place; the speed of reading has a place of its own below it, smaller. Never one place for both
- the font of the system, small sizes
- all 13 periods from 1m to 60d, besides the last run
- sensors, all sensors, suggestions and the chat are the right column; its width is changed with the line between the columns and remembered
- GPU charts are green, the temperature of the GPU turns yellow from 65 and red at 80 degrees (its memory, the processor and the SSD have limits of their own, see `sensors.ts`)
- the sensors are asked as often as the server; without `&monitor=` nothing about the hardware is shown
- pins and the crosshair are on all charts at once. Pointing at a row, a request, a name, an event or a line of the log marks its time on all of them, each with its average (heat and memory: the highest value), and what belongs to it in the tables
- scrollbars take no room on Windows
- the API key goes to the server and to nobody else

## Decisions

**D1** TypeScript modules in src/, esbuild -> ONE index.html (engine bundle as text, ui bundle). No runtime dependencies.

**D2** Engine (network, log, database, all sums) in a dedicated worker; page only draws. Fallback: same engine in the page if workers fail.

**D3** readings in columns (Float64 time + Float32 values) instead of objects.

**D4** charts on canvas, two layers (data / pointer). M4 decimation (first,min,max,last per pixel column). Redraw only if picture moves >= half a device pixel or data changed.

**D5** storage: localStorage keys local-llama-hud-*, IndexedDB "local-llama-hud" v1 (buckets, requests), the records in the format of the first version. A separate DB "local-llama-hud-recent" for the last hours of raw readings (replaces sessionStorage).

**D6** dropped: demo mode, router mode, i18n table, slot save/restore, sampler hints, LoRA card (one line instead), heuristics for counting without a log (simple fallback stays), SVG charts.

**D7** layout: stage (figures of now with the stream of tokens and a box for every slot, speed up / reading down, timeline of the agents, shared context stacked) on one axis of time; eight tiles, each with a small chart: context, tokens, model / tools, guessed tokens, cache, read again, all time, energy;
   tasks + speed by context; requests + tokens by hour; by day + settings; log; server. Right column: four GPU tiles, strips for the rest, all sensors, slots, counters of the server, suggestions, chat.

**D8** effects: token stream (1 dot = 1 token), gliding time, morph tile->large (View Transitions), boxes that turn into their place. Off on the server's own machine (GPU belongs to the model) unless turned on, and with prefers-reduced-motion. The live counter and the card of a finished run are always there.

**D9** 3D only where a third side has something to say, there it is on at first (the owner's wish; one click shows the flat chart, and what was chosen is remembered). On a plain canvas and without perspective: what is equally fast is equally high everywhere in the picture (`space.ts`). A first version, towers and a landscape of context x parallel, told little and stood still while the model worked. Now:
   - "Speed by context", flat: a dot for every request, rings for what runs now, and the usual speed of those that ran alone, of 2, 3, 4 and more at once. The lines go through the middle of groups of 15: with groups of five every new request bent them, and one saw trends that are none.
   - The same in 3D: context x time x speed, the newest in front. Every conversation is a line in the colour of its person; after a summary it begins anew, for there never was anything in between. It is seen from the front and only a little from above: from higher up the axis of the context climbs so much that a falling speed looks like a rising one. Colours belong to the box and to the floor. The walls have quiet shadows, and the one behind the usual speeds of the flat chart, so one sees whether something is slow or only has much company. What is pointed at is brought out with its whole conversation, and white is only what the pointer is at. What runs goes its real way to the point where it is now, five pictures a second at most; how fast everyone is stands in the key, where it does not move.
   - Up to 600 requests are drawn in full. Of more only the newest conversations, but whole ones, for a line that begins in the middle of a run is torn; the others become dust with ridges in it, the usual speed of those that ran alone for every part of the time. Hours without work are left out if there is work in less than half of the period (`worktime.ts`).
   - "Tokens by hour": 24 hours, 30 days, or both as a map, and only the map also as bars; so the map is what it opens with. Time has the tools on top of the model (D22). A colour of the map tells one amount only, so there it is all tokens together, or the model alone; a bar of tokens has two parts again. Hours at both ends that were empty on all days that are shown are left out of the bars.

**D10** One picture for everything: hardware, frame and live that arrive together are shown in one animation frame. The stage is drawn at most twice a second for periods over two minutes, the sensors once a second; between two pictures the compositor moves what glides.

**D11** Not used: OffscreenCanvas in the worker. Drawing takes about 1% of one core, and crosshair, names and figures (all DOM) would have to be kept in step with it.

**D12** "Model / tools" is the share of the working time in which the model was at work; the rest are pauses of two minutes at most in which only the client was. Every moment counts once: writing in any slot, else reading, else paused, else tools. It is made from all requests, the small ones too: they have no lane, but a pause ends with them. The columns beside it and in the large chart show when it was which. They are shares of all time, so they are lower than the figure of the tile. One of more than two minutes is measured by its whole length, also while it has only just begun (`wholeOf`): by its first minutes it would be at 100% and press all others flat. How much of the whole time that was tells "At work" above. Speeds are named: together, each, alone.

**D13** The totals lie in localStorage as before, with a copy in the page's own database: a page that is being closed can no longer write to localStorage from the worker, and browsers lose it more easily. The one with more requests counted is the newer one.

**D14** What the shared context holds is not the sum of the last texts of the slots. As soon as a request begins, llama-server (since b8658, with `--kv-unified` and `--cache-ram`) moves the texts of all idle slots to RAM. The log does not say it, but it follows from its lines, and `/slots` tells what each slot holds now. When a text left is noted as "so long after its end", by the number of its request: the start of the server is corrected now and then, and requests keep the time they were given first. Checked with a real log: right in all of the 145 cases in which it said what a slot still had. A client may tell another figure: Hermes shows, after a turn, the size of its first answer plus an estimate of four bytes for each token since, which is too low for code.

   Over days a column of the strip is as high as all slots together were at most in it (`fullestIn`), so the peak is the same in every period; before that it was the largest single conversation, 160k where 404k were in it. A start of which nothing is known any more is taken to have been like the one of now.

**D15** A tab that does not count (another one of the same browser does) reads from the database whose requests they are. Before that every request without a conversation got a line of its own, named after its slot.

**D16** The font of the system instead of one of its own: no licence to carry along, 17 KB less, and it looks like the other programs of the computer. It is a fifth wider, so the sizes are a little smaller.

**D17** Not every request counts the same in an average: a share of the cache, of guessed tokens or the energy is that of all their tokens together. So the large charts say the same as the tiles.

**D18** "At work" is the share of the time in which the server was on (its log, the readings of the hardware, its requests), not of the hours in which the computer was off.

**D19** The mark: a chart of three bars, the tallest one is a llama. Its colours are those of the flag of Ukraine (the owner's wish): the head is the blue half, all below it the yellow one. The blue is a little lighter, for that of the flag is hard to see on a dark page. In the tab of the browser it has one colour, which tells how it goes: blue at work, grey at rest, amber and red for trouble (`logo.ts`).

**D20** The wheel zooms by itself wherever the page behind the chart cannot be scrolled: in the focus mode (F), in the large charts and in a card that is as large as the window. Of the hours it changes how many days (or hours) are shown, and + and − do the same there. On the page it needs Ctrl, as a pinch does. It goes by the picture that is seen, which is always a moment behind the clock and stands still on a paused page (`wanted` in `state.ts`): what is under the pointer stays there. A stretch that ends at the present goes on with it (`range.live`), and once it is as long as the chosen period it is that period again. Nothing is older than 60 days: there a stretch stops and keeps its length. While a picture is being worked out the next step of the wheel waits for it. Esc first takes back what was zoomed, then closes.

**D21** "Speed by context" and "Tokens by hour" can be as large as the window. It is the card itself that moves into a dialog and back (`full.ts`), so nothing is built twice and all of its switches work there. With much room letters, lines and points are drawn larger too, by half as much as the chart (`Sheet.grows`).

**D22** The time of the client (its tools, or you) has one rule, in one place: `workBetween()` in `rows.ts`. A pause counts up to two minutes, small requests beside a conversation divide it, and a pause that goes on over the edge of a stretch counts up to the edge. The tile, its large charts, the hours, the hour that is running and an hour that is pointed at all ask there. Before that the tile left out small requests and began with the first request in the stretch: 9 s for an hour of which the column beside it said 1m 02s. Checked with a real log: right within 0.2 s for 28 stretches of all kinds, and the same as the page of long ago said.

**D23** A stretch of time says the same however one looks at it: alone or within a wider one, while its requests still run or long after, on a paused page, with the connection lost, pointed at or chosen. So what still runs belongs to every stretch that it has begun before, everything is worked out for the moment up to which the slots are known (`knownUntil`), a pause that goes on over an edge is told by the request that ended it, and a request that lies only partly in the stretch counts with its pace in there, not with its average. Since the wheel zooms by itself, narrow stretches are the usual case. Tried with 3,764 of them from a real morning, each against the wide one around it: the lines of the timeline were the same in 1,344 before and in 3,752 after, the others differ by about a second (`test/view.test.ts`).

## Facts

- all pages opened as files share one localStorage and one IndexedDB, whatever folder they are in (measured, Chrome 159), but every browser and every profile has its own
- worker timers in hidden tab 20/s of 20/s, page timers 1/s (measured, Chrome 159). Energy Saver freezes only CPU-heavy hidden tabs (>5 min) -> low CPU keeps collecting.
- 3D studies: accuracy 2D = 3D bars, people prefer 2D for reading values -> the flat chart is always one click away, and what is pointed at in 3D shows its exact numbers at the edges.
- old version: 77-176 ms/s main thread in this sandbox, 15 000 elements, 70 MB heap at 6 h.
- new version (same sandbox, no graphics card, so drawing is done by the processor): with 60 full days it opens in 0.2 to 0.4 s (before 1.1), switching to 30 / 60 days takes 0.05 to 0.08 s in the worker with 7,000 requests and 0.2 to 0.3 s with 30,000 (before 2.5 / 7.4 s in the page), 2 to 6 MB in the page and 21 MB in the worker for 30,000 requests.
- Local Network Access of Chrome does not concern pages opened as files, nor their workers.
- "Speed by context" with 5,000 requests takes 7 to 10 ms a picture in 3D and 9 to 11 ms flat, without the help of a graphics card and on a Mac that had much else to do (M4 Pro). While agents work the two cards together take 4 ms a second flat and 7 to 8 ms in 3D; when nothing runs they are not drawn at all.
