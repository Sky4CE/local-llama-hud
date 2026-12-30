# Audit of the old version

## Bugs and omissions
- B1 sensors: one failed answer of LibreHardwareMonitor -> 5 s timeout + 30 s pause (HW_RETRY_MS) = a hole of ~35 s, drawn as a long diagonal
- B2 a server that was closed was reported after 15 s; now after 5 to 7 s
- B3 names of tasks and notes given in a tab that does not count were lost; deleting the history left it in the other tabs
- B4 hours of the activity chart summed up requests that ran side by side, so an hour could not be compared with the run in it (11m 21s against 12m 57s)
- B5 words with underscores in the chat became italic in Cyrillic text

## Performance / memory
- P1 histories = one array of {t,v} objects per series (30 series): 6 h = 1.17 M objects, ~70 MB heap. Shared time column + Float32 = ~3 MB
- P2 historyWindow() copies the window of every series for every tile every second (garbage)
- P3 charts are SVG, rebuilt as DOM: 6 h = 15 000 elements, 65 000 nodes between two clean-ups
- P4 everything (network, log, statistics, drawing) on the main thread

## Facts
- hidden tab, measured (Chrome 159): page timers 1/s, timers of a worker 20/s of 20/s -> collect in a worker
- worker from a Blob on a file:// page: same IndexedDB, fetch, locks, OffscreenCanvas all work

## Mistakes of the new version that its tests found (all fixed)
- the large chart called itself without end while the pointer was over it, and every opening left its listeners behind: from the second opening on one click set several pins
- the stream of tokens began anew with every reading, because a request was recognised by its start, which moves a little
- a point that did not move was animated all the same: sixty pictures a second for nothing
- canvases were drawn at half the resolution where the screen is only simulated (developer tools)
- the last request before the page was closed could be missing in the totals
- what lies over a chart was drawn before the chart if it had been asked for first: the new points stood beside the old scale (`onTop` in `space.ts`)
- from 30 days back to 15 minutes the new requests were looked up at the places of the old ones. An exception in one listener keeps all that come after it from hearing anything
- the note at a dot vanished after some milliseconds: the stage hides every note that is not its own when the engine has answered what is pointed at

## Mistakes of the new version that a second look found (all fixed)
- a new rule has to reach what is already stored: raise `GROUPED` (`talks.ts`) with every change of the rules that sort requests into conversations, and let the second run know everything the first one has written
- after a restart of the server the last text from before stayed in the context, for hours
- an agent that began right after another one had ended was called "Summary"
- a request that had to pause was drawn as if its text had stayed: the strip went above the size of the context
- paused, or with the connection lost, pictures were worked out for the present although the slots were known only up to an earlier moment: 202k became 746 (`knownUntil`)
- without a log a request was counted before it was known that it had ended: one chat became six tasks. The repair was wrong at first too: it was tried with a made-up server that counts everything at the end, the real one counts what was in the cache at the beginning
- a slot that had been emptied for another request was still held for the owner of its last text: "the client has changed the text" where it had been pushed out of the cache
- one hour had two times of the tools on one page, in the tile and in the column (D22)
- an exception in the drawing of one chart stopped the upper surfaces of others until the page was loaded anew: a flag said "asked for" and only the drawing took it back. Now every sheet is drawn on its own, and what is asked for twice is done once (`canvas.ts`)
- after a night in which the computer slept with the page open, "today" stood under yesterday: the change of the day was looked for only in the last five seconds
- at every full hour the hour that was over became shorter while a request ran on, and longer again when it ended: the table knows only what has ended
- in Steps/s half of the running answers lay on the floor of the box: how many steps they need was looked up in the request right before, and a summary has none
- the crosshair of the keys came back by itself after Esc, and the left arrow went forward in time: the place on the screen was kept, not the moment
- one Esc closed the large chart and threw away the selection behind it
- the small charts told of a request that was 12 pixels away: in a chart of a day these are three hours
- a wider font needs other widths: the tables lost their last column in narrower windows, and figures ran over their small charts
- "7s ago" stood still for a quarter of an hour: what grows older has to be written again without anything new
- a figure seen by eye only: the lines of the usual speed changed their message from minute to minute, and the usual view made a falling speed look like a rising one. No test finds that, somebody has to look at it and ask what it says

## Mistakes of the new version that a third look found (all fixed)
- a stretch that ended a little before the present lost everything that was still running: bars, context and speed vanished until the request had ended. Whether it belongs there was asked by the age of the right edge, not by its beginning (D23)
- the average of a stretch that began or ended inside an answer was that of the whole answer: for ten seconds of it up to three times too high, and it is the first figure of the page
- on a paused page the wheel went into the time after the pause: the page reckoned from the clock, while the picture stood still
- where there was nothing to draw the engine sent nothing, so a large chart kept the picture of the time before, with all its figures
- a column of hours that had only just begun stood at 100% and pressed a week of others flat (`wholeOf`)
- over more than six hours the context was the largest single conversation, in large letters, beside a tile that said the right thing
- what is moved to another place in the page never hears that the pointer has left it: its note and all that it had lit up stayed (`full.ts`)
- the brake for pictures that take long had no effect, because another line asked for the picture at once. It had been put in without a test
- without a log the base was set beyond the counters: the next look took that for a restart, and what had ended meanwhile was lost. The made-up server of the tests counted prompts more simply than the real one and could not show it
- what had been counted while the log was away was counted once more when it came back
- a button stuck out of the window between 389 and 404 pixels, and the lines of the crosshair made a narrowed page wider than its window: at 420 and 1280 nothing of that is seen

## Mistakes of the new version that a real evening showed (all fixed)
Three agents at work for half an hour, summed up twenty times: 45 of 215 requests were given to the wrong one. A morning without a mistake had not shown any of it. Both are in `test/data` now.
- to the token as long as a text from the morning, so it was taken for its continuation: among hundreds of texts there is always one of that length. What the slot held comes first, then what is minutes old; after a longer rest only the last text of a conversation counts (`parentOf`)
- a summary that was asked for twice came back one token shorter and was no summary any more, so nobody was there to go on with it
- the chat that had waited for its agents for 27 minutes came back with nothing left in the cache, and was taken for one of them (`backFrom`)
- text that the client had replaced by a summary counted as "pushed out" or "text changed" when the new one was not much shorter: a minute of reading again, half of which was none (`isPacked`)
- agents that begin in the same millisecond changed their numbers when the first of them had ended. The server numbers its requests one after the other, and so do we

## Mistakes of the new version that its owner found (all fixed)
- the context was the sum of the last texts of all slots: 476k where 209k were in it. An idle slot is emptied as soon as another one gets a request (D14)
- the first repair compared moments, which move by some tenths of a second when the start of the server is corrected: the text came back. Now it goes by the number of the request
- in a tab that does not count, requests without a conversation got lines of their own, "Slot 0", "Slot 2", "Slot 3" (D15)
- the room that the lanes of a long period needed was kept for 15 seconds after a change to a short one: an empty strip that jumped away by itself
- both speeds shared one place, so reading was never to be seen while another slot was writing
- what is worked out has to be shown: the averages for a row that is pointed at were sent to the page and never drawn
