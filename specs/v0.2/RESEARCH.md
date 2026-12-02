# Research v0.2

Technical details needed to implement [SPEC.md](SPEC.md). Each fact is marked with where it comes from:

- **[xlate README]:** the `Streaming` section of `../xlate/README.md`.
- **[xlate src]:** read from `../xlate` source (`cmd/xlate/run.go`, `internal/service/runner.go`, `internal/service/openai/`).
- **[Tinycast docs]:** https://tinycast.dev/docs/extensions/compatibility and https://tinycast.dev/docs/extensions.
- **[probe]:** measured in Tinycast with the temporary Spawn Probe command (`src/spawn-probe.tsx`), 2026-12-02.
- **[Node]:** standard Node.js behaviour, which Raycast uses.
- **[unverified]:** an assumption to check on the first build.

## 1. `xlate --stream`

### Events

With `--stream`, stdout is newline-delimited JSON, one event per line. [xlate README]

```ts
type StreamEvent =
  | { type: 'start', source_lang: string, target_lang: string, services: string[] }
  | { type: 'delta', service: string, text: string }
  | { type: 'result', service: string, translation: string | null, error: string | null };
```

- `start` comes first and lists the services queried. [xlate README] Its order is the `--services` order, or alphabetical by name without `--services`, the same order as the `translations` array in the non-streaming output. [xlate src: `selectServices`]
- `start` is printed after language detection, so it carries the detected `source_lang` and the chosen `target_lang`. Detection takes about 0.2 s. [xlate src, v0.1 RESEARCH]
- One `result` per service, **in the order they finish**. A `result` is final. [xlate README]
- `delta` events come only from services that support streaming (currently `openai-compatible`). Each carries the next **non-empty** piece of text. [xlate README, xlate src: `StreamHandler.Delta`]
- A `result` with an `error` means any deltas already received for that service must be discarded. A `result` with a `translation` replaces the joined deltas. [xlate README]
- An `openai-compatible` server that ignores `"stream": true` and replies with plain JSON sends no deltas, only its `result`. [xlate src: `openai.TranslateStream`]
- Event handlers are serialized inside `xlate`, so lines are never interleaved. [xlate src: `runner.go`]

### How events are written

- Each event is encoded into a buffer and sent to stdout with one `Write`. stdout isn't buffered. [xlate src: `writeJSON`, `runStream`] So each event usually arrives in a `data` chunk of its own, but the reader must still buffer by line: a pipe may join events or split a long one.
- If a write to stdout fails, `xlate` stops printing events, writes one `xlate: writing output: …` line to stderr and carries on. [xlate src]

### Exit codes, stderr and history

- Exit codes are the same as without `--stream`: `0` at least one translation, `1` all failed, `2` usage or settings error. [xlate README]
- **Every exit-2 error happens before `start`** (flag parsing, settings, building services), so on exit 2 stdout is empty and stderr has the reason. [xlate src: `run.go`]
- History is written **after** every service has finished, once, with the full results. [xlate src: `run.go`]
- `xlate` installs no signal handlers, so SIGTERM ends it immediately and **a killed run writes no history**. [xlate src: no `signal.Notify`]
- An unknown flag exits 2 with `xlate: unknown flag: --<name> (see xlate --help)` on stderr, checked with `--bogus`. A binary without `--stream` would print the same with `--stream`. [probe of `assets/xlate`, 2026-12-02]
- The bundled `assets/xlate` is built from current `../xlate` and accepts `--stream`. [probe of `assets/xlate`]

## 2. Tinycast `child_process.spawn`

### What the docs say

- "`child_process.spawn` streams the command's output as it runs." [Tinycast docs]
- Writing to a running process is a known gap: "Input is sent once, when the command starts. Later writes are dropped". Sending the whole query with one `stdin.end(query)` still works. [Tinycast docs]
- `stream` and `events` are fully supported. [Tinycast docs]
- `kill()`, signals, process events and React re-render rates are **not** mentioned. [Tinycast docs]

### What the probe measured

| Probe | Result |
| --- | --- |
| `printf a; sleep 1; printf 'b\n'; …` | `data` events at +47, +1031, +2052, +3071 ms. **Output arrives live**, and **a partial line (`a`) is passed on by itself.** Then `exit` and `close`, both with `code=0`. |
| 100 lines, 20 ms apart | **100 `data` events for 100 lines**, ~27 ms apart, no grouping. The detail panel re-rendered on every event and kept up. |
| `你好` split after its second byte, 0.5 s apart | **One** `data` event at +535 ms with all 7 bytes (`e4 bd a0 e5 a5 bd 0a`). Chunks are `Buffer`s. Tinycast appears to hold back an incomplete UTF-8 character until it is complete. |
| Query on stdin, then output 1 s apart | `got: hello 世界` at +41 ms, `later` at +1032 ms. Stdin via `end()` and live output work together, the way `xlate` is called. |
| `kill()` on a running `sleep` | `kill()` returned `true`, `child.killed=true`. `exit` and `close` 32 ms later with **`code=15 signal=SIGTERM`**. `ps` 3 s later: **the process is gone.** |

### Differences from Node to code around

- **`child.pid` is always `0`** in Tinycast. [probe] Never use it.
- **On a signal, `code` is set as well as `signal`** (`code=15 signal=SIGTERM`), where Node gives `code=null`. [probe, Node] Check `signal` (or the extension's own "killed" flag) before treating `code` as an exit code. The current `close` handler is still correct because 15 is not 0, 1 or 2, but the new one must not rely on that.
- **Tinycast ignores changes to `List`'s `searchText` prop**: setting it to `''` leaves the typed text in the search bar. `clearSearchBar({ forceScrollToTop: true })` (listed as supported in the Tinycast docs) clears it, scrolls to the top and moves the selection to the first item. Setting `selectedItemId` alone didn't move the selection either. Keep setting the props too, for Raycast. [tested in Tinycast, 2026-12-03]
- **Node splits UTF-8 characters across chunks; Tinycast seemingly doesn't.** [probe, Node] Split lines on the `\n` byte in a `Buffer` and decode each complete line, so both behave the same. Never decode a chunk on its own.

## 3. Implementation notes

### `src/xlate.ts`

- Keep `runXlate(query, source, target)` resolving with an `XlateOutput` on exit 0 or 1, built from the events, and rejecting with an `Error` for a toast otherwise. Add an `onUpdate(partial)` callback and a way to stop the run (e.g. an `AbortSignal`, or return `{ done: Promise, stop() }`).
- State per run: `source_lang` and `target_lang` from `start`; per service, in `start` order: `{ service, translation, error, draft, done }`.
- Line handling: append each chunk to a pending `Buffer`; while it holds a `\n` byte, cut the line, decode it as UTF-8, `JSON.parse` it, apply it. A line that doesn't parse is ignored. A `delta` or `result` for a service not in `start` is ignored.
- `Translation` needs a pending state for the UI. Today `translation: null, error: null` renders as `No translation`. Either add optional fields (`pending?: boolean`, `draft?: string`) to `Translation`, or keep a separate type for live results.
- Re-rendering on every event is fine in Tinycast [probe]. Coalescing updates (e.g. one `onUpdate` per 50 ms) is optional.
- On `close`:
  - Stopped by the caller: settle quietly; the caller ignores it.
  - Watchdog fired: resolve or reject so the UI can keep finished results and mark the rest `No result after 30 s` (see SPEC). Unfinished services must not keep their drafts.
  - `code` 0 or 1 with no `signal`: resolve with the built output. If `start` never arrived, treat as invalid output (first stderr line, or `Invalid output from xlate`).
  - `code` 2: reject with stderr, as now; if stderr contains `unknown flag: --stream`, use the "too old" message instead.
  - Otherwise: reject with the signal or code, as now, but carry the partial output so finished results stay on screen.
- Stopping uses `child.kill()` (SIGTERM). Mark the run as stopped **before** calling it, so the `close` that follows is recognised.

### Rendering

- `translationsMarkdown` renders a pending service as `Translating…`, a draft as `literal(draft) + '…'`, and finished ones as now. Escape the draft with `literal` like any translation.
- `ResultActions` only offers finished successful results. Positions still come from the full list, so ⌃n matches the panel.

### `src/translate.tsx` and `src/history.tsx`

- `translate.tsx`: the `running` state gains `output?: XlateOutput` (partial). The accessory shows `source → target` as soon as it is known. Starting a new run stops the previous one before `runId` moves on.
- `history.tsx`: a pending entry (id like `pending`) is inserted at the top and updated through `onUpdate`; replaced or removed when the run ends (see SPEC).

## 4. Open questions for the first build

1. **Answered:** leaving the command with Esc while `xlate` runs does **not** kill it in Tinycast. It runs to the end and its entry appears in history. [tested in Tinycast, 2026-12-03] This is harmless, and the extension doesn't stop it on unmount (cancelling without a new run is out of scope).
2. Does an LLM sending many short deltas (one every ~20–50 ms) render as smoothly in a real detail panel with several services as the probe's single code block did?
