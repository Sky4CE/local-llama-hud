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

## Mistakes of the new version that a night of looking for them found (all fixed)
Six looks at it from six sides, a made-up server that does what the real one does, and tests for the whole page: more than 99% of the lines instead of 48%. The stories that have shown them are in `test/mistakes.test.ts`, `test/page-mistakes.test.ts` and in the files named here.

Counted twice, lost, or put in the wrong place (`outside.test.ts`, `trouble.test.ts`, `tabs.test.ts`):
- a start of the server that nobody has seen, for the page was paused or the computer slept: the new log was longer already than the old one had been, so it was read on in the middle. Now the last line that was read is asked for once more and compared
- the first look at the log failed, and what had happened while the page was closed was gone for ever; after three such looks the log was given up. That a look has failed says nothing about the log
- without `start.txt` nothing of the log was shown at first, and with an old one all of it stood on the wrong day. When the log was written last its own answer tells
- an answer that is no answer (HTML with status 200) was taken for a restart, and all was counted again
- a full disk or a localStorage that is refused: nothing was counted, or everything older than a day vanished. What cannot be stored is still there
- two tabs counted for some seconds after the computer had slept, or none did (D28)
- the clock was set back, and the page stood still for just as long: whatever waits for a moment waits for hours then
- a request that was refused counted with all of its old text; one that was stopped had "139% of the usual speed", for it had no guesses. And a refused one took the last answer of its chat out of the context, so the chat went on as its own agent

Figures (`figures.test.ts`):
- over more than six hours sensors, energy and "at work" were off by up to ten times: a stored record counted if its middle lay in the stretch, and then as a whole. It counts with the part that lies in there
- each of three was said to be as fast as all of them together, as long as none of them had ended
- the speed of a chat that was pointed at was that of others in its pauses
- `Math.max(...list)` ends with 63,537 values in a worker of Chrome: with 60 days of many agents the whole page stood still, the figures of now too. `maxOf` has no end, and whatever fails in a picture, what happens now is told
- slots with contexts of their own were measured by the context of one: 281% in red
- the pictures of tasks were made from the last day, which is read first, and kept: all older ones were empty

Who is who (`who.test.ts`, `stories.test.ts`): out of a hundred requests on days that nobody had tried before, 4 to 15 were given to the wrong one; now it is 0 to 4
- an agent that finds the text of another one in its slot has to read its own again, though that lies in RAM: the server only looks there if the slot would lose half of its text. So the size tells more than what is in the cache
- summaries of two agents within three seconds, and one of a chat that has begun with a long document. A summary with a short answer looks like the first request of an agent: only what comes after it tells, so it is looked at once more when the chat goes on
- a client that begins every prompt with the time of day: nothing of it is ever in the cache, and each of its requests was a chat of its own. There only the sizes tell
- a rule that looks right has to be counted. "Its text is still in RAM, so it would have been found" was wrong as soon as RAM was full, and made more mistakes than it prevented. What counts them is a few hundred made-up days with everybody's name known, with a large and with a small cache; and what they do not show the one real evening does: another such rule was right on all of the days and wrong there

What is said about trouble (`trouble.test.ts`):
- "Idle" with a green lamp while the model was loaded, "the computer is off" while a slow one read a prompt, "asleep" right after an answer, "busy with something else" where it was the server itself, "Context full" for an hour after somebody else's request had been refused

Hands and eyes (`hands.test.ts`, `page-*.test.ts`):
- the keyboard: rows that are made anew lost it, a finished answer took it, large charts did not give it back, a card opened in the corner of the window. R, F and the brackets did nothing on a Russian keyboard: letters go by their place now
- details that were open slid down with every new request, marked text was gone after a second, a full log ran away under somebody who read in it
- on a Mac ctrl and a click left a selection that stuck to the pointer; two fingers always zoomed in; two clicks within one picture opened two large charts
- the small window told of the time that the page showed, not of now
- after midnight yesterday still looked like today, "repeating?" stayed for hours: the sign by which a row is known has to have everything in it that is to be seen, also the day

Safety (`address.test.ts`, `build.test.ts`):
- `--api_key`, or a key that begins with a dash, was shown among the settings and stored. A redirect took the key along to another host. A `+` in the key was read as a blank
- a model that writes ">" two thousand times brought down the tab: boxes in boxes have an end now, after thirty
- everything from npm ran with a token that may write to the repository. The job that publishes gets the finished page now and runs nothing else
- nothing kept markup that had got into the page by mistake from running (D25)

## Mistakes that these repairs brought with them, or left (all fixed)
Six more looks at the whole change, each with the old engine beside the new one, and two that tried to refute what was found. Two repairs that are both right can be wrong together: "the clock was set back" and "a paused page stays where it was" threw away hours of readings.

Several tabs, pauses and the log (`engine.test.ts`, `outside.test.ts`, `tabs.test.ts`):
- a tab that went on after a pause counted once more what another one had counted meanwhile, and wrote its own empty minutes over the sensors that the other one had stored
- the browser needs some ms to give the lock. The tab asked once, got none and asked again two seconds later: without a log all that had ended in the pause was lost, and nobody was told of it
- the mark in the log was written down before the totals: a tab that was closed in between lost a request for good
- a log that the server still names but does not give any more: nothing was counted at all, for "a look that has failed says nothing about the log". After a minute it goes on without it
- two visits without the log were noted as one long stretch, and what was done between them was taken for counted
- a second tab that was opened at the same moment as the first one asked only whose the last 400 requests were: after some days without the page all older ones belonged to nobody in it. And it asked for a second and a half only, while the tab that counts may need longer for so many (`mistakes.test.ts`)
- one lost question for `server-old.log` was taken for "there is none", and what was unread in it was lost
- a slow look at the log put requests up to twelve seconds too late: the counters had gone on meanwhile
- who changed how often is asked lost the energy of the hours before: the old readings lay too far apart for the new interval

A model that sleeps (`outside.test.ts`):
- one call that got lost woke it, so did a page without a log that was opened meanwhile, and with `--no-slots` it was loaded again after every rest
- the line of the log that tells of its sleep was not followed: the chat that went on was a new one, and the strip stayed full
- after a new start the slots of the old one were shown until the next request, and without a log the new requests had no slot and no context
- somebody who came and went between two looks left a wrong amount in the context

Figures (`mistakes.test.ts`):
- a page that was opened in the middle of a long prompt said 0 tok/s for the time before that
- the time in which the server was started again was "tools" in the timeline and in the details, but not in the tile. One rule, one place: `startsIn` in `rows.ts`
- after a pause over midnight there was no today among the hours until the next full one
- the steps of an answer that was stopped were given to the next one
- who pointed at a chat with more than sixty requests got the sensors of its breaks too
- after a start with a smaller context 300k of the time before stood at 114%, and the tile told the size of the old one
- a request that was paused with its very first token had 63 tok/s for 150 and had read in no time: the log tells that moment to some ms only, and so the pause belonged to the reading
- on a day with more than some 2,000 requests the lanes were empty: a request narrower than a pixel became a part of the pause before it, and so did all that followed. The same after a request that had to wait, or after a long prompt: an hour was amber for one minute

Who is who (`demo.test.ts`, `clients.test.ts`):
- a new chat was given to somebody whose last text was a little shorter, though the log said that it could not be his (D34)
- separate short chats of one person were glued together, and agents that answer once were taken for summaries
- a test that counts kinds of mistakes is green with 20 of 100 requests in the wrong hands: "main: given to guest, 51 times" is one of them

The page (`page-mistakes.test.ts`, `page-charts.test.ts`, `npm run look`):
- after a click with the mouse the button that was made anew had the keyboard: the space bar pressed it again instead of pausing. Only a real browser shows it, so `npm run look` clicks and presses
- over a day "now" in a large chart and the context beside the stage were up to half a minute old
- the hour that is left out in spring could be chosen and was one second long, the second one in autumn was cut off
- a request that is pointed at lit up no stem over a week or more: a Float32 is off by a tenth of a second there
- `npm run look` said "nothing in the console" while the browser complained: that comes on a way of its own
- on a slow computer it was red for nothing: while a card still turns into its place nothing hears the mouse, and its clicks were lost
- its pages are opened at the same time and remember in one place what was chosen: one wrote "3D" just after another had written "flat", and the click of that one did the opposite. Green here, red on GitHub. It looks at the button now
- the moving tokens jumped back whenever another period was chosen, and in 3D they stood still as long as somebody turned the bodies. The first repair kept them away altogether where the server is asked every 2 or 5 seconds (`page-solid.test.ts`)

## The large chart in 3D: what was wrong before it was built in
The picture (`relief.test.ts`, held against what the made-up server did):
- time leaned with the ground, so it was read up to 40 s wrong. No test sees that: show the picture alone to an agent (or a person) who does not know it, ask what is in it, and compare the answers with what the server did
- a look at the server that came late was followed by one 0.3 s later, and what was written in between made a peak of twice the speed at the right edge (`calm`)
- a request that had begun a moment ago had written "44,000 tokens a second": a few tokens in a millisecond. Until it is known how fast it is, it stands as high as the others
- of an answer that had begun before the left edge all tokens were given to the part that is seen, and of one that the right edge cuts while it is read the text was there already. So a stretch said something else than the wide one around it (D23)
- the text of a paused request counted in full while it was out of the context
- without a log several requests that end between two looks are one row, and that stood there with the texts of all of them together: up to 2.6 times as deep as anybody ever was, and everybody else that much too flat. To divide them by how many had been seen was not enough: asked every 5 seconds, more come and go than are seen

Over days (`view.test.ts`, `relief.test.ts`, `page-solid.test.ts`):
- the page guessed the sums from segments in which many requests lay: with more than 4,000 of them people were missing, and one had the text of somebody hours later. Sums belong to the engine
- whoever was still at work had no block until his answer had ended
- a minute of work was a block of twelve hours
- somebody with two answers at once was half as high as the line behind him that he had made alone

The page (`page-solid.test.ts`):
- the curve and its numbers jumped whenever an agent came or left, and still did so once somebody had turned it by hand
- a second click while the bodies sank was lost
- on a paused page the key did not say what a line stands for: it was written before the bodies were made. And it said what one had stood for before, when another time was chosen while the chart was scrolled out of the window
- in narrow windows the key lay on the numbers of the pins, and in some wider ones it grew to six rows and pushed the chart down. The second one only a real browser shows: `npm run look` gives the key more marks than it will ever have
- frames around requests stayed when the pointer had left the other chart
