# Local Llama HUD

A dashboard for llama-server in one HTML file, opened from disk (`file://`). It is in use already.
@README.md tells how to open it and what is in which folder, @NOTES.md the decisions and why they were made. `AUDIT.md` lists mistakes that were already made once.

## Work on it

1. `npm run check`, `npm run lint` and `npm test` must stay clean, then `npm run build` writes `dist/index.html`. Never edit `dist/` by hand.
2. `npm run look` opens the built page in a Chrome of its own, without a window: it holds the figures against the lines `eval time` and `prompt eval time` of the log, sees that the page is never wider than its window (six sizes, from 1724 down to 360, with the large chart in 3D and flat) and opens and closes everything. `npm run look -- crowd slow` takes pictures of scenes of the demo, `npm run look -- cost` measures what the page costs. LOOK at the pictures in `dist/look`: no test sees what they show.
3. `npm run demo` plays the server for a browser of yours and prints the address to open; `npm run demo -- help` lists the scenes, for everything that can go wrong too. Use a browser profile of its own. Effects are off there at first, as on the server's own computer; the star in the status bar turns them on.

What has gone wrong once gets a story in `test/mistakes.test.ts` (the engine) or `test/page-mistakes.test.ts` (the page), red before the repair, and a line in `AUDIT.md`. If it needs a situation that the demo does not know, that gets a scene in `tools/scenes.ts` (`test/demo.test.ts` plays all of them). `tools/llama.ts` is the made-up llama-server of both: it knows whose every request was, and `mistakes()` in `test/story.ts` holds the page against that. `test/world.ts` gives the whole engine a clock of its own, so an hour takes no time. `test/page.ts` does the same for the page as a whole, in a made-up browser. The tests have to be right in every time zone: `TZ=Asia/Kolkata npm test`.

For the console and for tests: `hud.state` and `hud.view` in the page; `engine` in the worker (`engine.rows`, `engine.stats()`, `engine.buildFrame()`). The built page has short names for everything else: `npm run build -- --dev` keeps them.

Every folder has a `tsconfig.json` of its own: the engine does not know the page, the page not the worker, and `src/shared` neither. All strict rules are on. An indexed value that is certainly there gets a `!`, one that may be missing a check.

## What must not break

- **One file, no runtime dependencies.** It asks llama-server, its log and LibreHardwareMonitor, nobody else. The engine is text inside the page and starts as a worker from a Blob.
- **The history.** Names and formats of what is stored stay: localStorage `local-llama-hud-*`, IndexedDB `local-llama-hud` and `local-llama-hud-recent` (both version 1). All figures since the first day are in there. Another name for one of them would need a migration.
- **The API key** goes to llama-server only, never to LibreHardwareMonitor or to a log on another host, and stays behind the `#` of the address.
- **No `monitor=`, no hardware:** neither sensors nor anything worked out from them (energy, temperatures).
- **It must cost the model nothing.** /metrics and /slots are asked once per interval and never twice at the same time; where the model may be unloaded (`--sleep-idle-seconds`) the slots are left alone while nothing is at work, for asking wakes it (`resting` in `main.ts`); effects are off on the server's own computer.
- **The page only draws, the engine does the sums.** All that arrives together is shown in one picture (D10).
- The interface is in English. Its look: the list at the top of the notes.

## llama-server

- `/metrics` counts the tokens of an answer only when it has ended. The speed of now comes from `n_decoded` in `/slots`. What was in the cache is counted as soon as a request begins, and a prompt with the first token of its answer, or batch by batch while another slot writes; an older server (b9945) counts the prompt with the first token of the answer and says nothing about the cache. Without a log the figures of the request that begins must not be given to the one that has ended (`countPlain`).
- While it reads a prompt an older build answers only between two batches of 2048 tokens, so an answer can take a moment. That of 31 December 2026 answers meanwhile, with the counts of the last batch.
- An answer that was stopped is counted by that one too, tokens and steps, by a build of August 2026 it was not. So its steps belong to nobody (`handSteps` in `main.ts`).
- It hands out its own log when started with `--path <folder> --log-file <folder>/server.log`. The page looks for `server.log` by itself, and for `start.txt`, a copy of the start file, to show the settings. With the log every finished request has its exact figures; without it they are worked out from `/metrics` and `/slots`.
- With one context for all slots (`--kv-unified`) and a cache in RAM, an idle slot does not keep its text: as soon as a request begins in ANY other slot, the server moves the text to RAM and the slot is empty. So the last texts of all slots must never be added up (`src/engine/context.ts`, `test/context.test.ts`). `n_prompt_tokens` in `/slots` tells what a slot holds now, also of idle ones.
- A request is recognised by its `task` number. Who sent it (main chat, agent, summary) is not in any answer: `talks.ts` and `who.ts` work it out from the sizes of the prompts. Whoever changes these rules has to raise `GROUPED` in `talks.ts`, else they never reach the requests that are stored already, and has to count before and after: `DAYS=1-12 npx vitest run test/who.test.ts --silent=false` (then 13-24, 101-112: two minutes each) plays made-up days of which everybody's name is known, `SEEDS=1-8 npx vitest run test/clients.test.ts --silent=false` 34 other kinds of clients, and `test/demo.test.ts` whole histories with two people. Count the requests, not the kinds of mistakes (`inWrongHands`). Rules that looked right have made more mistakes than they prevented.
- A request gets the slot whose text is most like its own, if more than a tenth of it is in common, else the one that was not used for the longest time. Only if that slot would lose more than half of its text does the server look into its cache in RAM. So an agent that finds the text of another one in its slot has to read its own again. When RAM is full the oldest text is thrown out: the log tells that ("making room for prompt cache entry"), but not whose it was. When the context is full the texts of idle slots are purged, and those do not go to RAM.
- While the model is loaded every address answers 503. /metrics, /props, /models and /health leave a sleeping model alone, /slots and /lora-adapters wake it and begin its rest anew, also with --no-slots (read in the source of llama.cpp on 31 December 2026; a build of August 2026 is still woken by /metrics too).

## The name

"Local Llama HUD" is in: the comment and `<title>` of `src/index.html` (the tab takes it from there), `h1` in `src/ui/bar.ts`, and the headings of `README.md`, `NOTES.md` and this file. `local-llama-hud` is in `package.json` and in the names of what is stored, see above.

## Publishing

It is public: `github.com/Sky4CE/local-llama-hud`. Nothing personal goes in: addresses, keys and names of one computer belong into `CLAUDE.local.md`, which git leaves out. Every push runs the types, the tests and the build. `dist/` is not in git: a tag `v…` builds the page and puts it into a release. The tag is the version, there is no other number to change (`package.json` has none).

A release, in the order in which it never stands there without its page:

1. On the website a new release with a new tag such as `v1.2.0` and its description, but only `Save draft`.
2. `git tag v1.2.0` on the commit of `main` whose CI is green, then `git push origin v1.2.0`. The workflow tests and builds, finds the draft and puts `index.html` into it: three to four minutes.
3. `npm run build` on the same commit and the same day (the date is in the page) gives the same file: `shasum -a 256 dist/index.html` has to be the sum that the website shows beside it. Then `Publish release`.

Without a draft the workflow makes the release by itself, with a list of the pull requests as its description.

## Not checked yet

- How much of a real graphics card the page takes: so far measured only without one.
- A real Windows: the scrollbars that take no room were tested by simulation.
- A real server that sleeps, and one that writes its cache to a disk (`--cache-disk`).
- The rules that tell the main chat, agents and summaries apart (`src/engine/talks.ts`) are tested with the bare numbers of one real day (`test/data/requests.txt` and `evening.txt`, `test/talks.test.ts`) and with made-up stories (`test/stories.test.ts`). Other clients than Hermes are only made up (`test/clients.ts`): a fifth of their requests is given to the wrong one, most where a client sums up in its own way or sends a list of single questions.
- A real server that shares the beginning of a prompt between two slots that are at work: new in llama.cpp, on by itself with `--kv-unified` if the memory of the model can do it. The log tells it ("copying the first 8200 tokens of the prompt from slot 1"), the made-up one does it with `shares`, and the rules know that such tokens say nothing about whose a request is. But what is shared counts once for every slot in the context, so that looks fuller than it is.
