# Local Llama HUD

A live dashboard for [llama-server](https://github.com/ggml-org/llama.cpp/tree/master/tools/server) (llama.cpp) in one HTML file. Nothing to install, no dependencies, no cloud: you open the file in a browser and it talks to your own server, and to nobody else.

[![CI](https://github.com/Sky4CE/local-llama-hud/actions/workflows/ci.yml/badge.svg)](https://github.com/Sky4CE/local-llama-hud/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

![The whole dashboard while a chat and its three agents are at work](docs/dashboard.webp)

## What it shows

- **Speed now and over time**: generating and reading the prompt, for all slots together and for each of them, from the last minute to 60 days
- **Who is at work**: a timeline of the main chat, its agents and the summaries in between, worked out from the server log. It stands in 3D: everybody is as high as he writes fast and as deep as his text is long. One click shows it flat
- **The context**: how full it is, who fills it, and for how many more requests there is room
- **The cache**: how much of every prompt came from it, what had to be read again and why
- **Speculative decoding**: how many of the guessed tokens were kept
- **Model or tools**: whether the time goes into the model or into the client's tools
- **The hardware** (optional): GPU, CPU, memory, disk and energy, through LibreHardwareMonitor
- **History**: every request, totals by hour and by day, and which settings were faster. It stays in your browser

## A closer look

![The large chart as large as the window: a chat, and then its three agents side by side, each on a strip of the ground](docs/large-chart.webp)

The large chart alone in the window (`F`). Everybody stands on a strip of his own: the higher he is, the faster he writes, and the deeper, the longer his text. The blue line behind them is all of them together, the pink band is what was read, and at the bottom lies the context that they fill.

| ![Speed by context: a line for every conversation, over context and time](docs/speed-by-context.webp) | ![Tokens by hour: a bar for every hour of the last weeks](docs/tokens-by-hour.webp) |
|:---:|:---:|
| **Speed by context**: how much slower it gets as the text grows, and with company | **Tokens by hour**: what was written and read in every hour of the last 30 days |
| ![Half an hour in the large chart: a chat that starts its agents again and again](docs/hour.webp) | ![The same half hour in the flat chart](docs/flat.webp) |
| **A longer time**: who worked when, how fast and with how much text, up to 60 days | **The same, flat**: one click away, and the page remembers what you like better |

## Quick start

1. Download `index.html` from the [latest release](https://github.com/Sky4CE/local-llama-hud/releases/latest), or [build it](#build-it-yourself).
2. Start llama-server with `--metrics` (see [below](#set-up-llama-server) for all that is worth turning on).
3. Open the file in a browser and add the address of your server:

       file:///C:/llm/dashboard/index.html?server=http://192.168.1.10:8080&monitor=http://192.168.1.10:8085#key=change-me

Bookmark that address. Without sensors leave `monitor=` out, without an API key leave `#key=` out.

| In the address | What it does |
|---|---|
| `server=` | Address of llama-server |
| `#key=` | API key. It stays in the browser and is only ever sent to that server |
| `monitor=` | Address of LibreHardwareMonitor. Without it nothing about the hardware is shown |
| `log=` | Another place of the log on llama-server itself, such as `/logs/server.log`. By default the page looks for `server.log`; with nothing behind the `=` it does without |
| `poll=` | How often to ask, in ms (200 to 60000). The list in the status bar does the same |

It is developed and tested in Chrome, on macOS. Edge and other browsers built on Chromium 120 or newer should do as well; Firefox and Safari have not been tried.

## Set up llama-server

Only `--metrics` is a must. The other options make more visible:

| Option | Why |
|---|---|
| `--metrics` | Counters of tokens and time. **Required** |
| `--slots` | What every slot does right now. On by default, just do not turn it off |
| `--path <folder> --log-file <folder>/server.log` | The server hands out its own log. With it every request has exact figures, and the page can tell chats, agents and summaries apart. Without it they are worked out from the counters |
| `--api-key <key>` | Worth having as soon as the server listens on your network |
| `--host 0.0.0.0` | To open the page on another computer than the server |
| `-np 4 --kv-unified --cache-ram 8192` | Several requests at once that share one context, and a cache in RAM for those that wait |

Two things to know about `--path`:

- The server hands out **everything** in that folder, to everybody if there is no API key. Use a folder of its own for the log.
- That folder takes the place of the web page that llama-server has built in.

If there is a `start.txt` beside the log, a copy of the Windows start file, the page shows the settings of every start and compares how fast they were. It leaves the key, the paths and the addresses out.

### Example for Windows

[`examples/start-server.bat`](examples/start-server.bat) does all of this: it keeps the log of the last start, writes `start.txt`, starts LibreHardwareMonitor if it is there, and runs the server. Change the lines at the top and start it. The core of it:

```bat
set "SERVER=C:\llm\llama.cpp\llama-server.exe"
set "MODEL=unsloth/Qwen4-35B-A3B-GGUF:UD-IQ4_XS"
set "LOGDIR=C:\llm\log"

"%SERVER%" ^
  -hf "%MODEL%" --no-mmproj ^
  -ngl 999 -ot "per_layer_token_embd=CPU" ^
  -c 131072 -np 4 --kv-unified --cache-ram 8192 ^
  -b 2048 -ub 512 -fa on -ctk q8_0 -ctv q8_0 --jinja ^
  --temp 1.0 --top-p 0.95 --top-k 20 --min-p 0.0 ^
  --metrics --slots ^
  --path "%LOGDIR%" --log-file "%LOGDIR%\server.log" ^
  --api-key "change-me" --host 0.0.0.0 --port 8080
```

The model is only an example: [Qwen4-35B-A3B](https://huggingface.co/Qwen/Qwen4-35B-A3B) in the [quantization by Unsloth](https://huggingface.co/unsloth/Qwen4-35B-A3B-GGUF), about 32 GB to download. `-ot "per_layer_token_embd=CPU"` belongs to it and leaves its largest table in RAM. Any other model works the same way: take one that fits your GPU.

### Linux and macOS

```sh
mkdir -p ~/llm/log
llama-server -hf unsloth/Qwen4-35B-A3B-GGUF:UD-IQ4_XS --no-mmproj -ngl 999 -c 131072 -np 4 --kv-unified \
  --metrics --slots --path ~/llm/log --log-file ~/llm/log/server.log \
  --api-key change-me --host 0.0.0.0 --port 8080
```

## Sensors (optional)

llama-server knows nothing about the hardware. For load, power, temperatures, memory and energy the page asks [LibreHardwareMonitor](https://github.com/LibreHardwareMonitor/LibreHardwareMonitor), which has to run **on the computer of the server** (Windows):

1. Download it from its [releases](https://github.com/LibreHardwareMonitor/LibreHardwareMonitor/releases) and unpack it.
2. Start it **as administrator**, else most readings of the processor are missing.
3. Turn on **Options → Remote Web Server → Run**. The port is under *Interface / Port*, 8085 unless you change it. Leave *Authentication* off: the page does not sign in there.
4. Allow the port in the Windows firewall if the page is opened on another computer.
5. Add `&monitor=http://<server>:8085` to the address of the page, before the `#`.

Without `monitor=` nothing about the hardware is asked or shown.

## Keys

`R` last run, `1`…`9` and `0` periods, `F` only the large chart, `Space` pause, arrows step through time, `+` `-` zoom, `Enter` pin, `Esc` back, `?` all of them. In a large chart the wheel zooms, on the page it does with `Ctrl`. `Alt` and a drag turn the timeline in 3D.

## Privacy

- The page asks llama-server, its log and LibreHardwareMonitor. There is no telemetry and nothing is loaded from the internet. Only its own two scripts may run in it.
- The API key stands behind the `#` of the address, which browsers do not send along. It is still part of your bookmark: do not share that.
- Everything it remembers is in the browser (localStorage `local-llama-hud-*`, IndexedDB `local-llama-hud` and `local-llama-hud-recent`). Every browser and every profile has a history of its own.

## Build it yourself

Node 22.18, 24, or 26 and newer, which runs the TypeScript of `tools` as it is. What `npm ci` installs is only needed to build and test; the result has no dependencies.

```sh
git clone https://github.com/Sky4CE/local-llama-hud.git
cd local-llama-hud
npm ci
npm run build     # src/ -> dist/index.html
```

The page is made smaller, but not disguised: `npm run build -- --dev` gives the same with all of its names, for a look with the developer tools.

| Command | What it does |
|---|---|
| `npm run build` | Writes `dist/index.html`, the whole dashboard |
| `npm run check` | Checks the types, with every strict rule there is |
| `npm run lint` | Looks for what the types do not find |
| `npm test` | Runs the tests; `npm run coverage` also tells what they do not reach |
| `npm run demo` | Plays a llama-server and its sensors, to look at the page without either. Build first, then open the address it prints |
| `npm run look` | Opens the built page in a Chrome without a window, holds its figures against the log, opens everything in it, and leaves pictures in `dist/look` |

| Folder | What is in it |
|---|---|
| `src/shared` | What both sides need: numbers, formats, the list of sensors, the messages between page and engine (`protocol.ts`) |
| `src/engine` | Runs in a worker: asks the server and the sensors, reads the log, counts, stores, and works out every picture |
| `src/ui` | Runs in the page and only draws: `stage.ts` the large chart, `relief.ts` its lanes in 3D, `rail.ts` the sensors, `kpis.ts` the tiles, `work.ts` tasks and requests, `slots.ts` slots and counters of the server, `bar.ts` the status bar, `large.ts` and `full.ts` what covers the whole window, `link.ts` what lights up together, `space.ts` the 3D scenes, … |
| `test` | Small tests of what can be tested alone, made-up stories of a client that are played to the whole engine (`stories.test.ts`), and the whole page in a made-up browser (`page-….test.ts`) |
| `tools` | The build, the look at the page in a real browser, and the demo: `llama.ts` is a made-up llama-server, `computer.ts` its sensors, `scenes.ts` what happens there |
| `examples` | A start file for the server |

How a picture comes about: the engine sends `live` (what happens now), `frame` (everything that belongs to the chosen period, already reduced to the width of the screen) and tables. The page keeps the latest of each and draws all of it in one go.

`NOTES.md` holds the decisions and why they were made, `AUDIT.md` the mistakes that were already made once.

### The demo

`npm run demo` plays a good day without end: a chat that starts agents, tools at work, two people at once, long texts that are summed up. What one hopes never to see has scenes of its own, `npm run demo -- help` lists them:

| Scene | What happens |
|---|---|
| `crowd` | More requests than slots, and more text than the context holds: some wait, others are paused |
| `full` | An answer is cut off at the end of the context, then a request is refused |
| `slow` | Another program on the graphics card, then heat, then too little memory |
| `stuck`, `circles`, `errors` | A model that hangs, one that repeats itself, requests that are stopped or fail |
| `restart`, `crash`, `silence` | The server is started again with other settings, goes down, or takes every call without an answer |
| `again`, `blind`, `sleep` | Texts that have to be read again, sensors that go away, a model that is unloaded |
| `many`, `one`, `apart` | Sixteen slots, a single one, or slots that do not share one context |
| `plain`, `older`, `bare`, `key` | A server without a log, an old one, one without `--metrics`, one with a key |
| `all` | Everything that goes wrong, one after the other |

`--days 30` gives it a history of so many days, `--seed 3` other numbers, and a number is the port. The tests play the same scenes.

## Known limits

- The rules that tell chats, agents and summaries apart were worked out with [Hermes Agent](https://github.com/NousResearch/hermes-agent) as the client. Others may be sorted less well.
- Tried with llama.cpp b13809. Older servers (b9945) work, but say less about the cache.

## Contributing

Issues and pull requests are welcome. Please run `npm run check`, `npm run lint` and `npm test` before you send one, and `npm run look` if it changes what is to be seen. When you attach a server log or a start file, take the API key out first.

## License

[MIT](LICENSE)
