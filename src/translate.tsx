import { Action, ActionPanel, Icon, LaunchProps, List, Toast, getSelectedText, showToast } from "@raycast/api";
import { useEffect, useRef, useState } from "react";
import { XlateOutput, runXlate } from "./xlate";

type Args = { text: string; source: string; target: string };

// Text exactly equal to this means "translate the text selected in the app Tinycast/Raycast opened over".
const SELECTION = "__SELECTION__";

type State = { status: "running" } | { status: "done"; output: XlateOutput } | { status: "failed"; message: string };

// The text being shown on the left and its results on the right.
type Current = { text: string; state: State };

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export default function Command(props: LaunchProps<{ arguments: Args }>) {
  // A blank optional argument arrives as "" (Raycast's "-" choice, or an empty Tinycast field) and means auto.
  const source = props.arguments.source || "auto";
  const target = props.arguments.target || "auto";

  const [resolving, setResolving] = useState(true);
  // Why there is nothing to translate at launch (e.g. no selection), shown until the first search.
  const [emptyReason, setEmptyReason] = useState<string>();
  const [current, setCurrent] = useState<Current>();
  const [searchText, setSearchText] = useState("");
  const started = useRef(false);
  // Only the latest run may update the screen.
  const runId = useRef(0);

  function translate(text: string) {
    const id = ++runId.current;
    setSearchText("");
    setCurrent({ text, state: { status: "running" } });
    runXlate(text, source, target).then(
      (output) => id === runId.current && setCurrent({ text, state: { status: "done", output } }),
      (err) => {
        if (id !== runId.current) return;
        const message = errorMessage(err);
        setCurrent({ text, state: { status: "failed", message } });
        showToast({ style: Toast.Style.Failure, title: "Translation failed", message });
      },
    );
  }

  useEffect(() => {
    if (started.current) return;
    started.current = true;

    async function resolveText(): Promise<{ text?: string; reason?: string }> {
      const arg = props.arguments.text;
      if (arg !== SELECTION) return { text: arg };
      try {
        return { text: await getSelectedText(), reason: "No text selected" };
      } catch (err) {
        // Tinycast reports a missing selection as "getSelectedText (no selection) is not supported…";
        // only a missing permission is worth surfacing, everything else just means nothing to read.
        const accessibility = /accessibility/i.test(errorMessage(err));
        return { reason: accessibility ? "Allow Accessibility access to read the selection" : "No text selected" };
      }
    }

    // Empty text (from a deeplink, quicklink or an empty selection) never calls xlate; the user types instead.
    resolveText().then(({ text, reason }) => {
      setResolving(false);
      if (text && text.trim() !== "") translate(text);
      else setEmptyReason(reason);
    });
  }, []);

  const pending = searchText.trim();
  const output = current?.state.status === "done" ? current.state.output : undefined;

  return (
    <List
      isLoading={resolving || current?.state.status === "running"}
      isShowingDetail={!!current}
      filtering={false}
      searchText={searchText}
      onSearchTextChange={setSearchText}
      searchBarPlaceholder={current ? "Type new text to translate" : "Type text to translate"}
      selectedItemId={pending ? "translate" : "current"}
    >
      {!resolving && !current && !pending && (
        <List.EmptyView icon={Icon.Text} title="Type text to translate" description={emptyReason} />
      )}
      {pending && (
        <List.Item
          id="translate"
          title={`Translate "${pending}"`}
          icon={Icon.Globe}
          detail={<List.Item.Detail markdown={current ? detailMarkdown(current.state) : ""} />}
          actions={<ResultActions onTranslate={() => translate(searchText)} current={current} output={output} />}
        />
      )}
      {current && (
        <List.Item
          id="current"
          title={current.text}
          icon={Icon.Text}
          accessories={output ? [{ text: `${output.source_lang} → ${output.target_lang}` }] : undefined}
          detail={<List.Item.Detail markdown={detailMarkdown(current.state)} />}
          actions={<ResultActions current={current} output={output} />}
        />
      )}
    </List>
  );
}

function detailMarkdown(state: State): string {
  if (state.status === "running") return "Translating…";
  if (state.status === "failed") return literal(state.message);
  return state.output.translations
    .map((t, i) => {
      const body = t.translation !== null ? literal(t.translation) : `⚠ ${literal(t.error ?? "No translation")}`;
      const label = i < 9 ? `*${literal(t.service)} · ⌃${i + 1}*` : `*${literal(t.service)}*`;
      return `${body}\n\n${label}`;
    })
    .join("\n\n---\n\n");
}

// Return translates when there is typed text (onTranslate), otherwise copies the first translation.
// ⌃1–⌃9 copy the current results either way.
function ResultActions({
  onTranslate,
  current,
  output,
}: {
  onTranslate?: () => void;
  current?: Current;
  output?: XlateOutput;
}) {
  // Keep each result's panel position, so ⌃n matches the number shown in the panel.
  const results = (output?.translations ?? [])
    .map((t, i) => ({ service: t.service, text: t.translation, position: i + 1 }))
    .filter((r): r is { service: string; text: string; position: number } => r.text !== null);
  const first = results[0];

  return (
    <ActionPanel>
      {onTranslate ? (
        <Action title="Translate" icon={Icon.Globe} onAction={onTranslate} />
      ) : first ? (
        <Action.CopyToClipboard title={`Copy ${first.service}`} content={first.text} />
      ) : current ? (
        <Action.CopyToClipboard title="Copy Query" content={current.text} />
      ) : null}
      <ActionPanel.Section>
        {results.map((r) => (
          <Action.CopyToClipboard
            key={r.position}
            title={`Copy ${r.service}`}
            content={r.text}
            shortcut={r.position <= 9 ? { modifiers: ["ctrl"], key: String(r.position) as "1" } : undefined}
          />
        ))}
        {current && (onTranslate || first) && <Action.CopyToClipboard title="Copy Query" content={current.text} />}
      </ActionPanel.Section>
    </ActionPanel>
  );
}

// Escape Markdown so the text is shown literally, keeping line breaks.
function literal(text: string): string {
  return text.replace(/[\\`*_{}[\]()#+\-.!|<>~&]/g, "\\$&").replace(/\n/g, "  \n");
}
