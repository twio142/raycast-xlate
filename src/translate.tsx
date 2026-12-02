import { Action, ActionPanel, Icon, LaunchProps, List, Toast, getSelectedText, showToast } from "@raycast/api";
import { useEffect, useRef, useState } from "react";
import { XlateOutput, runXlate } from "./xlate";

type Args = { text: string; source: string; target: string };

// Text exactly equal to this means "translate the text selected in the app Tinycast/Raycast opened over".
const SELECTION = "__SELECTION__";

type State = { status: "running" } | { status: "done"; output: XlateOutput } | { status: "failed"; message: string };

// The query is unknown until the selection has been read.
type Query = { status: "resolving" } | { status: "empty"; reason?: string } | { status: "ready"; text: string };

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export default function Command(props: LaunchProps<{ arguments: Args }>) {
  // A blank optional argument arrives as "" (Raycast's "-" choice, or an empty Tinycast field) and means auto.
  const source = props.arguments.source || "auto";
  const target = props.arguments.target || "auto";

  const [query, setQuery] = useState<Query>({ status: "resolving" });
  const [state, setState] = useState<State>({ status: "running" });
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return;
    started.current = true;

    async function resolveText(): Promise<Query> {
      const arg = props.arguments.text;
      if (arg !== SELECTION) return arg.trim() === "" ? { status: "empty" } : { status: "ready", text: arg };
      try {
        const selected = await getSelectedText();
        return selected.trim() === "" ? { status: "empty", reason: "No text selected" } : { status: "ready", text: selected };
      } catch (err) {
        return { status: "empty", reason: errorMessage(err) };
      }
    }

    // Deeplinks and quicklinks can launch the command with empty text; never call xlate then.
    resolveText().then((q) => {
      setQuery(q);
      if (q.status !== "ready") return;
      runXlate(q.text, source, target).then(
        (output) => setState({ status: "done", output }),
        (err) => {
          const message = errorMessage(err);
          setState({ status: "failed", message });
          showToast({ style: Toast.Style.Failure, title: "Translation failed", message });
        },
      );
    });
  }, []);

  if (query.status === "resolving") return <List isLoading />;

  if (query.status === "empty") {
    return (
      <List>
        <List.EmptyView icon={Icon.Text} title="Nothing to translate" description={query.reason} />
      </List>
    );
  }

  const text = query.text;
  const output = state.status === "done" ? state.output : undefined;

  return (
    <List isLoading={state.status === "running"} isShowingDetail filtering={false}>
      <List.Item
        title={text}
        icon={Icon.Text}
        accessories={output ? [{ text: `${output.source_lang} → ${output.target_lang}` }] : undefined}
        detail={<List.Item.Detail markdown={detailMarkdown(state)} />}
        actions={<CopyActions query={text} output={output} />}
      />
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

function CopyActions({ query, output }: { query: string; output?: XlateOutput }) {
  // Keep each result's panel position, so ⌃n matches the number shown in the panel.
  const results = (output?.translations ?? [])
    .map((t, i) => ({ service: t.service, text: t.translation, position: i + 1 }))
    .filter((r): r is { service: string; text: string; position: number } => r.text !== null);
  const first = results[0];

  return (
    <ActionPanel>
      {first ? (
        <Action.CopyToClipboard title={`Copy ${first.service}`} content={first.text} />
      ) : (
        <Action.CopyToClipboard title="Copy Query" content={query} />
      )}
      <ActionPanel.Section>
        {results.map((r) => (
          <Action.CopyToClipboard
            key={r.position}
            title={`Copy ${r.service}`}
            content={r.text}
            shortcut={r.position <= 9 ? { modifiers: ["ctrl"], key: String(r.position) as "1" } : undefined}
          />
        ))}
        {first && <Action.CopyToClipboard title="Copy Query" content={query} />}
      </ActionPanel.Section>
    </ActionPanel>
  );
}

// Escape Markdown so the text is shown literally, keeping line breaks.
function literal(text: string): string {
  return text.replace(/[\\`*_{}[\]()#+\-.!|<>~&]/g, "\\$&").replace(/\n/g, "  \n");
}
