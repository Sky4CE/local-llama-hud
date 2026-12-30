# Local Llama HUD

A dashboard for llama-server in one HTML file, opened from disk (`file://`). It is in use already.
@README.md tells how to open it and what is in which folder, @NOTES.md the decisions and why they were made. `AUDIT.md` lists mistakes that were already made once.

## Work on it

1. `npm run check` and `npm test` must stay clean, then `npm run build` writes `dist/index.html`. Never edit `dist/` by hand.
2. Look at the result: `npm run demo` plays a server and prints the address to open: a main chat with three agents, then a pause of two minutes, without end. Use a browser profile of its own, and look at a wide window (1724 × 994), a small one (1280 × 720) and a phone (420, 390 and 360 wide: the page must never be wider than its window). Effects are off there at first, as on the server's own computer; the star in the status bar turns them on.
3. Check figures against the source, not by eye: the sums on the page must be those of the lines `eval time` and `prompt eval time` in `http://127.0.0.1:8091/server.log`.

A fault of the engine gets a story in `test/stories.test.ts`: `test/story.ts` plays a client and a llama-server with their log, `test/world.ts` gives the whole engine a clock of its own, so an hour takes no time.

For the console and for tests: `hud.state` and `hud.view` in the page; `engine` in the worker (`engine.rows`, `engine.stats()`, `engine.buildFrame()`).

## What must not break

- **One file, no runtime dependencies.** It asks llama-server, its log and LibreHardwareMonitor, nobody else. The engine is text inside the page and starts as a worker from a Blob.
- **The history.** Names and formats of what is stored stay: localStorage `local-llama-hud-*`, IndexedDB `local-llama-hud` and `local-llama-hud-recent` (both version 1). All figures since the first day are in there. Another name for one of them would need a migration.
- **The API key** goes to llama-server only, never to LibreHardwareMonitor or to a log on another host, and stays behind the `#` of the address.
- **No `monitor=`, no hardware:** neither sensors nor anything worked out from them (energy, temperatures).
- **It must cost the model nothing.** /metrics and /slots are asked once per interval and never twice at the same time; effects are off on the server's own computer.
- **The page only draws, the engine does the sums.** All that arrives together is shown in one picture (D10).
- The interface is in English. Its look: the list at the top of the notes.

## llama-server

- `/metrics` counts the tokens of an answer only when it has ended. The speed of now comes from `n_decoded` in `/slots`. What was in the cache is counted as soon as a request begins, and a prompt with the first token of its answer, or batch by batch while another slot writes; an older server (b9945) counts the prompt with the first token of the answer and says nothing about the cache. Without a log the figures of the request that begins must not be given to the one that has ended (`countPlain`).
- While it reads a prompt it answers only between two batches of 2048 tokens, so an answer can take a moment.
- It hands out its own log when started with `--path <folder> --log-file <folder>/server.log`. The page looks for `server.log` by itself, and for `start.txt`, a copy of the start file, to show the settings. With the log every finished request has its exact figures; without it they are worked out from `/metrics` and `/slots`.
- With one context for all slots (`--kv-unified`) and a cache in RAM, an idle slot does not keep its text: as soon as a request begins in ANY other slot, the server moves the text to RAM and the slot is empty. So the last texts of all slots must never be added up (`src/engine/context.ts`, `test/context.test.ts`). `n_prompt_tokens` in `/slots` tells what a slot holds now, also of idle ones.
- A request is recognised by its `task` number. Who sent it (main chat, agent, summary) is not in any answer: `talks.ts` and `who.ts` work it out from the sizes of the prompts. Whoever changes these rules has to raise `GROUPED` in `talks.ts`, else they never reach the requests that are stored already.

## The name

"Local Llama HUD" is in: the comment and `<title>` of `src/index.html` (the tab takes it from there), `h1` in `src/ui/bar.ts`, and the headings of `README.md`, `NOTES.md` and this file. `local-llama-hud` is in `package.json` and in the names of what is stored, see above.

## Publishing

It is public: `github.com/Sky4CE/local-llama-hud`. Nothing personal goes in: addresses, keys and names of one computer belong into `CLAUDE.local.md`, which git leaves out. Every push runs the types, the tests and the build. `dist/` is not in git: a tag `v…` builds the page and puts it into a release. The tag is the version, there is no other number to change (`package.json` has none): a new release on the website with a new tag such as `v1.1.0` on `main` is all it takes.

## Not checked yet

- How much of a real graphics card the page takes: so far measured only without one.
- A real Windows: the scrollbars that take no room were tested by simulation.
- The rules that tell the main chat, agents and summaries apart (`src/engine/talks.ts`) are tested with the bare numbers of one real day (`test/data/requests.txt` and `evening.txt`, `test/talks.test.ts`) and with made-up stories (`test/stories.test.ts`), but never with another client than Hermes.
