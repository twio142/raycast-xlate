# Raycast Xlate

Translate text with several services at once from Raycast or Tinycast, using the `xlate` CLI. All results appear side by side, and any one of them is a keystroke away from your clipboard.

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

To translate something else, type it into the search bar on the results page and press Return.

### Translate the selection

Pass `__SELECTION__` as the text to translate whatever is selected in the app you were using:

```
tinycast://extensions/xlate/translate?arguments=%7B%22text%22%3A%22__SELECTION__%22%7D
```

In Tinycast, save this as a quicklink with a shortcut, or run it with `open -g '…'`. If nothing is selected, type the text instead and press Return.
