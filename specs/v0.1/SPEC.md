# Specification

A Raycast extension that translates text with [`xlate`](../xlate/), which queries several translation services at once.

It must work in both Raycast and Tinycast. Tinycast is the primary target. See [RESEARCH.md](RESEARCH.md) for the technical details behind this spec.

## Bundled `xlate`

The extension ships its own copy of the `xlate` binary in `assets/xlate`. The build copies it from `../xlate/xlate`, so rebuild `xlate` first and then rebuild the extension to pick up changes. The extension never looks up `xlate` on `PATH`.

`xlate` still reads its own settings file (`~/.config/xlate/settings.json`) and writes its own history, exactly as it does on the command line.

## Command: Translate

One `view` command. You type the query as a command argument and press Return **once**. There is no form screen.

### Arguments

| Argument | Type     | Required | Maps to                  |
| -------- | -------- | -------- | ------------------------ |
| Text     | text     | yes      | the query, sent on stdin |
| From     | dropdown | no       | `-s` / `--source_lang`   |
| To       | dropdown | no       | `-t` / `--target_lang`   |

- Type the command name, Tab into the Text field, type or paste the query, optionally Tab to From and To, then press Return.
- A pasted paragraph is fine.
- From and To left empty always mean `auto`: detect the source; translate into your `primary_lang`, or `secondary_lang` if the text is already in `primary_lang`. In Raycast, "empty" is the dropdown's `-` choice; in Tinycast, which shows these arguments as plain text fields, it is an empty field.
- **Language list** (both From and To): English (`en`), Chinese Simplified (`zh-Hans`), German (`de`), Japanese (`ja`), Korean (`ko`), French (`fr`), Spanish (`es`), Italian (`it`). In Tinycast, type the code.

To change the languages offered, edit the `data` arrays of the `source` and `target` arguments in `package.json`, then rebuild and reinstall. Each entry is `{ "title": "Japanese", "value": "ja" }`, where `value` is a BCP 47 tag that `xlate` accepts. Don't add an `auto` entry: leaving the argument empty already means `auto`.

`xlate` runs once, when the command opens. Nothing is sent to any service before you press Return. If the text is empty or only whitespace (possible when launched from a deeplink or quicklink), `xlate` is not run at all and the list shows "Nothing to translate".

### Translating the selection

If Text is exactly `__SELECTION__`, the extension translates the text selected in the app you were using before the launcher opened, instead of the literal string. This is never a fallback: any other text, including an empty one, is used as is. If nothing is selected, or the selection can't be read, the list shows "Nothing to translate" with the reason.

This is meant for deeplinks, e.g. `open -g '<Translate deeplink>?arguments=%7B%22text%22%3A%22__SELECTION__%22%7D'` (`{"text":"__SELECTION__"}`). Because the input never changes, Tinycast's "Always Allow" only has to be granted once. Reading the selection needs the Accessibility permission, and works only in apps that expose their selection through macOS Accessibility.

### Results

A `List` with the detail panel on:

```
┌──────────────────────┬────────────────────────────────┐
│ ▸ Hello, world       │ 你好，世界                     │
│   en → zh-Hans       │ DeepL · ⌃1                     │
│                      │ ────────────────────────────── │
│                      │ 你好，世界                     │
│                      │ Google · ⌃2                    │
│                      │ ────────────────────────────── │
│                      │ ⚠ timeout after 10s            │
│                      │ Youdao · ⌃3                    │
└──────────────────────┴────────────────────────────────┘
```

- **Left (list):** exactly one item, the query, with the source and target languages next to it (e.g. `en → zh-Hans`).
- **Right (detail panel):** **all** results together, one below the other with a horizontal line between them, in the order `xlate` returns them. Each result is the translation, followed by a small italic line with its service name and shortcut (`DeepL · ⌃1`). A service that failed shows `⚠` and its error message in place of the translation.
- While `xlate` runs, the list shows a loading indicator and the panel says `Translating…`.

The detail panel can't be focused or selected, so results are copied with actions:

| Key     | Action                                                                                                       |
| ------- | ------------------------------------------------------------------------------------------------------------ |
| Return  | Copy the first successful result                                                                             |
| ⌃1 … ⌃9 | Copy result 1 … 9, numbered as in the panel. A failed result has no copy action, so its number does nothing. |
| ⌘K      | Lists every action by name: `Copy DeepL`, `Copy Google`, ..., and `Copy Query`                               |

If every service failed, Return copies the query instead.

### Errors

| `xlate` exit code       | Meaning                                                        | Extension behaviour                                                                |
| ----------------------- | -------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| `0`                     | At least one service succeeded                                 | Show results                                                                       |
| `1`                     | Every service failed                                           | Show results; every result shows its error                                         |
| `2`                     | Usage or settings error (e.g. missing keys in `settings.json`) | The panel shows the message from stderr; a failure toast says `Translation failed` |
| other / failed to start | The binary is missing, not executable or crashed               | The panel shows the reason; a failure toast says `Translation failed`              |

## Preferences

All optional. Each one is passed to `xlate` as an environment variable, which overrides the same field in `settings.json`. They only apply to services whose name in `settings.json` matches the variable (e.g. a service named `deepl`).

| Preference        | Type     | Environment variable |
| ----------------- | -------- | -------------------- |
| DeepL API Key     | password | `DEEPL_API_KEY`      |
| Google API Key    | password | `GOOGLE_API_KEY`     |
| Youdao App ID     | password | `YOUDAO_APP_ID`      |
| Youdao App Secret | password | `YOUDAO_APP_SECRET`  |
| OpenAI API Key    | password | `OPENAI_API_KEY`     |

Leave them empty to keep using the keys in `settings.json`. Keys that are only exported in your shell (or a `.env` / `.envrc`) are **not** visible to the extension.

## Building and installing

```sh
npm install
npm run build      # runs `ray build`
```

- **Tinycast:** Settings → Extensions → Install → choose the folder `~/.config/raycast/extensions/xlate` (where `ray build` writes its output). Tinycast copies the folder when it installs, so **install it again after every rebuild**.
- **Raycast:** `npm run dev` imports the extension in development mode.
