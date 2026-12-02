# Specification v0.2: streamed results

v0.2 shows each result as soon as it is known instead of waiting for the slowest service. Everything not mentioned here stays as it is in v0.1 and the current code. See [RESEARCH.md](RESEARCH.md) for the technical details behind this spec.

## Why

Today the extension waits for `xlate` to exit, so the panel says `Translating…` until the last service answers or times out. DeepL or Google usually answer well before an LLM does, and an LLM's text can be shown while it is still being written. `xlate --stream` reports both, one event at a time.

## Bundled `xlate`

- The bundled `assets/xlate` **must** support `--stream`.
- The extension always runs `xlate --stream -s <from> -t <to>`, with the query on stdin as before.
- There is no fallback to the non-streaming mode. If the bundled binary is too old, `xlate` exits 2 with an unknown-flag error. The panel then shows `The bundled xlate is too old: rebuild it from ../xlate` instead of the raw message, and the failure toast stays as it is.

## Command: Translate

### While translating

```
┌──────────────────────┬────────────────────────────────┐
│ ▸ Hello, world       │ 你好，世界                     │
│   en → zh-Hans       │ deepl · ⌃1                     │
│                      │ ────────────────────────────── │
│                      │ 你好…                          │
│                      │ openai · ⌃2                    │
│                      │ ────────────────────────────── │
│                      │ Translating…                   │
│                      │ youdao · ⌃3                    │
└──────────────────────┴────────────────────────────────┘
```

- **Before anything is known** (language detection takes about 0.2 s), the panel says `Translating…` as in v0.1.
- **As soon as `xlate` reports the languages and services**, the item shows `source → target`, and the panel shows one block per service, in the order `xlate` lists them. A service with nothing yet shows `Translating…` with its label.
- **A service sending its text in pieces** shows the text so far followed by `…`.
- **A finished service** shows its final translation, or `⚠` and its error. Text received in pieces is replaced by the final translation. If the service failed, that text is dropped.
- **The order never changes** while results arrive, so the ⌃n shown for a service stays the same from the first block to the end. Services are not reordered by when they finish.
- The list shows the loading indicator until `xlate` exits.

### Actions while translating

- A copy action (`Copy <service>`, ⌃n) exists only for a service that has **finished** successfully. Text that is still arriving can't be copied.
- Return copies the first finished successful result in panel order. Its title names the service, so ⌘K shows what Return will copy. This can change while results arrive: if result 2 finishes before result 1, Return copies result 2 until result 1 is done.
- Before any service has finished successfully, Return copies the query.
- When text is typed in the search bar, Return translates it, as in v0.1.

### Starting a new translation while one runs

Typing new text (or `/lang`, `/swap`) and pressing Return **stops** the running `xlate` before starting the new one. The stopped run is not written to history, because `xlate` only writes history after every service has finished.

### Timeouts and failures after results arrived

`xlate` gives each service its own timeout (`10s` by default), so it normally finishes by itself. The extension's 30 s watchdog stays as a last resort.

| What happened | Panel | Toast |
| --- | --- | --- |
| Exit 0 or 1 | Every block shows its final result or error | none, as in v0.1 |
| Exit 2 (before any event) | The error message, as in v0.1 | `Translation failed` |
| Watchdog fired | Results that finished stay. Every unfinished service shows `⚠ No result after 30 s`, and any partial text is dropped | `Translation timed out` |
| Crash, signal or other exit code after `start` | Results that finished stay. Every unfinished service shows `⚠ xlate stopped before this service finished` | `Translation failed` with the reason, as in v0.1 |
| Spawn error, or a crash before `start` | The reason, as in v0.1 | `Translation failed` |

A stopped run (see above) shows nothing and raises no toast, because its results are never shown.

## Command: Translation History

Translating an entry again (`/lang`, `/swap`) streams too:

- Return adds a **pending entry** at the top of the list right away and selects it. Its title is the query; its panel shows results arriving, exactly as in Translate. The animated toast stays.
- When `xlate` exits with 0 or 1, the list reloads history and selects the new entry, as now. With history turned off, the pending entry becomes a session-only entry, as now.
- On failure (exit 2, crash, spawn error), the pending entry is removed and the failure toast is shown, as now. On timeout, the pending entry stays with the results that finished, so they can still be copied, and the toast says `Translation timed out`.
- While one translation runs, Return on another entry still does nothing.
- The pending entry has copy actions for finished results only, like Translate.

## Out of scope

- A setting to turn streaming off.
- Showing which service is slow, or how long each took.
- Cancelling a run without starting a new one.

## Cleanup

Remove the temporary **Spawn Probe** command (`src/spawn-probe.tsx` and its `commands` entry in `package.json`).
