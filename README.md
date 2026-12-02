# Raycast Xlate

Translate text with several services at once from Raycast or Tinycast, using the [`xlate`](https://github.com/twio142/xlate) CLI. All results appear side by side, and any one of them is a keystroke away from your clipboard.

## Setup

1. Put an `xlate` binary in `assets/xlate`, and set it up as usual in `~/.config/xlate/settings.json`.
2. Build: `npm install && npm run build`.
3. Install:
    - **Tinycast:** Settings → Extensions → Install → choose `~/.config/raycast/extensions/xlate`. Install it again after every rebuild.
    - **Raycast:** `npm run dev`.

API keys can also be set in the extension's preferences instead of `settings.json`.

## Usage

Type **Translate**, press Tab, enter the text, and press Return. Optionally Tab on to **From** and **To** (e.g. `ja`); leave them empty for automatic detection and target.

| Key     | Action                                        |
| ------- | --------------------------------------------- |
| Return  | Copy the first translation                    |
| ⌃1 … ⌃9 | Copy translation 1 … 9                        |
| ⌘K      | All copy actions, including the original text |

### On the results page

Type into the search bar and press Return:

| You type       | It translates                                            |
| -------------- | -------------------------------------------------------- |
| `new text`     | `new text`                                               |
| `/ja new text` | `new text` into Japanese                                 |
| `/ja`          | the current text again, into Japanese                    |
| `/swap`        | the first translation back, with the languages exchanged |

The `/` forms only work when From and To were left empty, and the `/ja new text` form works at launch too. Nothing runs when the text is already in that language, or when source and target would be the same.

### Translate the selection

Pass `__SELECTION__` as the text to translate whatever is selected in the app you were using:

```
tinycast://extensions/xlate/translate?arguments=%7B%22text%22%3A%22__SELECTION__%22%7D
```

In Tinycast, save this as a quicklink with a shortcut, or run it with `open -g '…'`. If nothing is selected, type the text instead and press Return.

### Translation history

Run **Translation History** to browse past translations, newest first. It reads xlate's own history file (`$XDG_DATA_HOME/xlate/history.jsonl`, or `~/.local/share/xlate/history.jsonl`) and only calls xlate when you run a command. Type to filter by the original text or any translation. Return copies the first translation, ⌃1–⌃9 copy each service's result. The list is empty when `history` is `false` in `settings.json`.

Type `/<code>` (e.g. `/ja`) or `/swap` to act on the selected entry: the list stops filtering and the entry shows what Return will do. Return re-translates the entry's text into that language, or translates its first result back into the source language, and the new result appears at the top of the list.
