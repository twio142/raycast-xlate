# Research

Technical details needed to implement the spec in [README.md](README.md). Each fact is marked with where it comes from:

- **[xlate src]:** read from `../xlate` source (`cmd/xlate/run.go`, `internal/config/paths.go`, `internal/service/service.go`).
- **[Tinycast docs]:** stated in Tinycast's documentation (links below).
- **[Raycast docs]:** Raycast's developer documentation, partly from memory. Check against https://developers.raycast.com when in doubt.
- **[unverified]:** an assumption to check on the first build.

## 1. Tinycast runtime

Sources: https://tinycast.dev/docs/extensions, https://tinycast.dev/docs/extensions/compatibility, https://tinycast.dev/docs/extensions/installing, https://tinycast.dev/docs/extensions/customising

- **Not Node.js.** Extensions run in JavaScriptCore. Tinycast runs the same `package.json` and built command files that Raycast does, and renders the UI natively in SwiftUI. [Tinycast docs]
- **Supported components:** `List` with sections, empty views and item details (`isShowingDetail` / `List.Item.Detail`). `Form` with every field type, including text area, password and dropdown. `ActionPanel` with sections and submenus, and every built-in `Action`. [Tinycast docs]
- **Supported APIs:** `Clipboard`, `LocalStorage`, `Cache`, `environment`, `getPreferenceValues`, `showToast`, `showHUD`, `useNavigation`, `Icon`, `Color`, `openExtensionPreferences`, among others. [Tinycast docs]
- **Supported Node built-ins:** `path`, `fs`, `fs/promises`, `os`, `child_process`, `buffer`, `events`, `stream`, `util`, among others. `child_process.spawn` streams output as the command runs. [Tinycast docs]
- **Known gap: writing to a running `spawn`.** "Input is sent once, when the command starts. Later writes are dropped." [Tinycast docs] Consequence: write the whole query to stdin in one `stdin.end(query)` call right after spawning, and never write to it again.
- **Not supported:** `AI`, `BrowserExtension`, `WindowManagement`. None of these are needed. [Tinycast docs]
- **`@raycast/utils`** is not mentioned anywhere in the Tinycast docs. Don't depend on it. Use `@raycast/api` and plain `child_process`. [Tinycast docs, by omission]
- **One foreground command at a time.** Starting a command stops the previous one and discards its engine. Nothing carries over between runs except `LocalStorage`, `Cache` and stored form values. [Tinycast docs]
- **Command arguments:** "When a command takes arguments, small fields appear after what you typed. tab moves from the search field through each field and back, and return in any of them runs the command. If a required field is empty, the command doesn't run and the cursor moves to that field." "Every argument is sent, as an empty string if you left it blank." [Tinycast docs] So an empty From/To arrives as `""` and must be mapped to `auto`.
- **Dropdown arguments in Tinycast:** the docs say "small fields" without naming types. [unverified] If dropdown arguments don't render, drop From/To and always use `auto`.
- **Newlines in a pasted argument:** not documented for Raycast or Tinycast. [unverified] Check what a pasted multi-line paragraph arrives as.
- **Actions:** the ⌘K menu lists the actions, Return runs the first one, and each action's own shortcut works. [Tinycast docs]
- **The detail panel is read-only.** `List.Item.Detail` renders Markdown; it can't take focus and has no selectable parts, in Raycast or Tinycast. Picking one result to copy must go through actions. [Raycast docs]

## 2. Installing in Tinycast

Source: https://tinycast.dev/docs/extensions/installing

- **Install from a folder:** "Choose any folder that contains a manifest and built command files, like a project you just built yourself." [Tinycast docs]
- **What gets copied:** Tinycast copies only `package.json`, the built commands, `assets/` and any packages bundled into `node_modules`. It never copies source maps. [Tinycast docs] So the bundled `xlate` binary **must** live in `assets/`.
- The copy goes to Tinycast's Application Support folder. Every rebuild of the extension needs a reinstall ("Extensions installed from GitHub or a folder are never checked. To update one, install it again."). [Tinycast docs]
- **Executable bit:** whether Tinycast's copy keeps the `+x` bit on `assets/xlate` is [unverified]. Raycast has also been known to lose it. The extension must check `fs.accessSync(bin, fs.constants.X_OK)` before the first run and `fs.chmodSync(bin, 0o755)` if that fails.
- **`ray build` output:** without `-o`, `ray build -e dist` writes to `~/.config/raycast/extensions/<name>` (here `~/.config/raycast/extensions/xlate`: `package.json`, `translate.js`, `assets/`). That is the folder to install in Tinycast. `-o <dir>` changes it. [verified on the first build]

## 3. Calling xlate

Source: [xlate src] `cmd/xlate/run.go`

### Invocation

```ts
const bin = path.join(environment.assetsPath, "xlate");
const child = spawn(bin, ["-s", source, "-t", target], { env });
child.stdin.end(query);
```

- **Query on stdin.** With no positional argument, xlate reads all of stdin and removes **one** trailing `\n` (`strings.TrimSuffix`). [xlate src]
- **Why not an argument:** xlate uses `pflag`. There's no `--` handling to rely on, so a query starting with `-` would be parsed as a flag, and more than one positional argument is a usage error. [xlate src]
- **Empty query:** if `strings.TrimSpace(query) == ""`, xlate exits 2 with `empty query`. The Text argument is `required`, so the launcher refuses to run with it empty; a whitespace-only query would still reach xlate and show this error, which is acceptable. [xlate src]
- **Flags:** `-s` / `--source_lang` and `-t` / `--target_lang` take `auto` (case-insensitive) or a BCP 47 tag parsed with `golang.org/x/text/language.Parse`. An invalid tag exits 2 with `invalid --source_lang "…"`. Other flags (`--services`, `--config`, `--no-history`) are not used by the extension. [xlate src]
- **Always pass `-s` and `-t` explicitly**, including `auto`. It costs nothing and makes the call independent of xlate's defaults.

### Environment

- `HOME` **must** be set. xlate finds `settings.json` at `$XDG_CONFIG_HOME/xlate/settings.json`, falling back to `$HOME/.config/xlate/settings.json`. It finds the history file at `$XDG_DATA_HOME/xlate/history.jsonl`, falling back to `$HOME/.local/share/xlate/history.jsonl`. With `HOME` empty, both become relative paths and xlate fails or writes to the wrong place. [xlate src]
- Whether Tinycast's `process.env` includes `HOME` is [unverified]. Build the child environment explicitly so it doesn't matter:

    ```ts
    const env = { ...process.env, HOME: process.env.HOME || os.homedir() };
    ```

- **API key preferences** are added on top, and only when non-empty, so an empty preference never hides a key from `settings.json`: `DEEPL_API_KEY`, `GOOGLE_API_KEY`, `YOUDAO_APP_ID`, `YOUDAO_APP_SECRET`, `OPENAI_API_KEY`. xlate's variable name is `<SERVICE NAME>_<FIELD>`, upper-cased, with anything other than letters and digits turned into `_`. Environment variables win over the file. [xlate src, xlate README]
- **`PATH`:** not needed, because the binary is called by absolute path and xlate itself runs no other programs. Tinycast notes that "apps opened from the Dock don't get your terminal's `PATH`". [Tinycast docs]

### Output

xlate prints one JSON object to stdout. It's on one line when stdout isn't a TTY, which is always the case here. [xlate src]

```ts
type XlateOutput = {
  source_lang: string; // detected or given; "und" if detection failed
  target_lang: string;
  translations: { service: string; translation: string | null; error: string | null }[];
};
```

- Entries come in alphabetical order by service name (no `--services` is passed). [xlate src]
- `source_lang` is `und` for text with no letters (numbers, punctuation, emoji). Display it as is. [xlate README]

### Exit codes and streams

| Code | stdout | stderr | Extension |
| --- | --- | --- | --- |
| `0` | JSON | maybe `xlate: warning: writing history: …` | Parse JSON, push results. Ignore stderr. |
| `1` | JSON | maybe the same history warning | Parse JSON, push results (all rows are errors). |
| `2` | empty | `xlate: <reason>` (can be several lines, e.g. one per missing key) | Show stderr in the detail panel, trimmed, `xlate: ` prefix removed; failure toast `Translation failed`. |
| other, signal, or `error` event | anything | anything | Show the spawn error message (e.g. `ENOENT`, `EACCES`) or `xlate exited with code N` in the detail panel; failure toast. |

- Listen for `close` (not `exit`) so all of stdout has been read before parsing.
- If stdout fails to parse as JSON on code 0 or 1, treat it as a failure and show the first line of stderr, or "Invalid output from xlate".
- **Timing:** language detection adds about 0.2 s. Each service has its own timeout from `settings.json` (default `10s`), and they run in parallel, so a call takes at most about the slowest service's timeout plus detection. A 30 s watchdog that kills the child is a reasonable safety net. [xlate README]
- **History is written on every call** (unless `history: false` in `settings.json`). This is the reason the extension translates only on submit, not as you type.

## 4. Raycast API pieces

Source: [Raycast docs] https://developers.raycast.com

### Manifest (`package.json`)

```jsonc
{
  "$schema": "https://www.raycast.com/schemas/extension.json",
  "name": "xlate",
  "title": "Xlate",
  "description": "Translate text with several services at once",
  "icon": "icon.png",            // 512×512 PNG in assets/
  "author": "<raycast-username>", // required by `ray build`/`ray lint`
  "license": "MIT",
  "commands": [
    {
      "name": "translate", "title": "Translate", "description": "…", "mode": "view",
      "arguments": [
        { "name": "text", "type": "text", "placeholder": "Text", "required": true },
        { "name": "source", "type": "dropdown", "placeholder": "From", "required": false,
          "data": [{ "title": "English", "value": "en" } /* … no "auto" entry: blank means auto */] },
        { "name": "target", "type": "dropdown", "placeholder": "To", "required": false,
          "data": [{ "title": "English", "value": "en" } /* … no "auto" entry: blank means auto */] }
      ]
    }
  ],
  "preferences": [
    { "name": "deeplApiKey", "title": "DeepL API Key", "description": "…", "type": "password", "required": false }
    // … one per key in README
  ],
  "dependencies": { "@raycast/api": "^1.x" },
  "devDependencies": { "typescript": "…", "@types/node": "…", "@types/react": "…" },
  "scripts": {
    "build": "cp ../xlate/xlate assets/xlate && ray build -e dist",
    "dev": "cp ../xlate/xlate assets/xlate && ray develop"
  }
}
```

- Preference `type` values: `textfield`, `password`, `checkbox`, `dropdown`, `appPicker`, `file`, `directory`. Each one has `name`, `title`, `description`, `type`, `required`, plus optional `default` and `placeholder`. Read them with `getPreferenceValues<Preferences>()`.
- Put the copy step in `build` itself, not in `prebuild`. pnpm doesn't run `pre*` scripts by default, and Tinycast prefers pnpm.
- `assets/xlate` is about 146 MB. Keep it out of version control.

### Arguments

- At most 3 arguments per command. Types: `text`, `password`, `dropdown`. Each has `name`, `type`, `placeholder`, `required`; dropdowns also have `data: { title, value }[]`.
- The command receives them as `props.arguments`: `export default function Command(props: LaunchProps<{ arguments: Arguments.Translate }>)`. `ray build` generates the `Arguments.Translate` type in `raycast-env.d.ts`.
- Map `""` (argument left blank: Raycast's `-` choice, or an empty Tinycast field) to `auto` for `source` and `target`. The lists must not contain an `auto` entry, since Raycast already offers `-`.

### Running once

- Start xlate in a `useEffect` with an empty dependency list, keep the result in state, and guard with a ref so it runs exactly once per launch. Each launch with new arguments is a fresh command run, so there's no re-run logic.

### Results List

- `<List isLoading={running} isShowingDetail filtering={false}>` with exactly **one** `List.Item`:
  - `title`: the query (cut off in the row if long).
  - `accessories`: `[{ text: "en → zh-Hans" }]` once xlate returns (`source_lang → target_lang`).
  - `detail`: `<List.Item.Detail markdown={…} />` holding **all** results:

    ```md
    你好，世界

    *DeepL · ⌃1*

    ---

    你好，世界

    *Google · ⌃2*

    ---

    ⚠ timeout after 10s

    *Youdao · ⌃3*
    ```

    Escape Markdown characters in translations, queries and errors so they show literally. Keep line breaks inside a translation as Markdown line breaks.
  - While running, the markdown is `Translating…`. On exit 2 or a spawn error, it is the error text.
- `filtering={false}` so typing in the search bar doesn't hide the only item.

### Copy actions

- `ActionPanel` on the item, in this order:
  1. The first successful result, as `Action.CopyToClipboard` (`title: "Copy <service>"`, no shortcut so Return runs it). If every service failed, this slot is `Copy Query` instead.
  2. One `Action.CopyToClipboard` per successful result, `title: "Copy <service>"`, `shortcut: { modifiers: ["ctrl"], key: "<n>" }` where `n` is its 1-based position in the panel (only for positions 1–9). Failed results get no action.
  3. `Copy Query`.
- The first successful result therefore appears twice (Return and its ⌃n). That's intended.
- `Action.CopyToClipboard` shows its own confirmation in Raycast. Whether Tinycast shows one is [unverified]; add a `showHUD` only if it doesn't.
- Whether ⌃1–⌃9 shortcuts reach the action in Tinycast, rather than being taken by the launcher, is [unverified].

### Toasts

- `showToast({ style: Toast.Style.Failure, title: "Translation failed", message })` for exit code 2 and spawn errors.

## 5. Open questions for the first build

1. Do dropdown arguments (From / To) render in Tinycast?
2. What does a pasted multi-line paragraph arrive as in the Text argument?
3. Do ⌃1–⌃9 action shortcuts work in Tinycast?
4. Does `assets/xlate` keep its executable bit after Tinycast copies it? (The runtime `chmod` covers this either way, if the asset folder is writable.)
5. Is `HOME` present in Tinycast's `process.env`? (The explicit `os.homedir()` fallback covers this.)
6. Does `Action.CopyToClipboard` show a confirmation in Tinycast?
7. Which `@raycast/api` major (1.x or 2.x) does Tinycast support?
