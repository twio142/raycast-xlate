import type { XlateOutput } from './xlate';
import { Action, ActionPanel, Icon } from '@raycast/api';

// One result per service, separated by rules; ⌃n labels match the copy shortcuts in ResultActions.
// A service still running shows its text so far, or `Translating…` before it has any.
export function translationsMarkdown(output: XlateOutput): string {
  return output.translations
    .map((t, i) => {
      const body = t.pending
        ? t.draft
          ? `${literal(t.draft)}…`
          : 'Translating…'
        : t.translation !== null
          ? literal(t.translation)
          : `⚠ ${literal(t.error ?? 'No translation')}`;
      const label = i < 9
        ? `\`${t.service} · ⌃${i + 1}\``
        : `\`${t.service}\``;
      return `${body}\n\n${label}`;
    })
    .join('\n\n---\n\n');
}

// Return translates when there is typed text (onTranslate), otherwise copies the first finished translation.
// ⌃1–⌃9 copy the finished results either way; text still arriving can't be copied.
export function ResultActions({
  onTranslate,
  translateTitle = 'Translate',
  query,
  output,
  onDelete,
}: {
  onTranslate?: () => void
  translateTitle?: string
  query?: string
  output?: XlateOutput
  onDelete?: () => void
}) {
  // Keep each result's panel position, so ⌃n matches the number shown in the panel.
  const results = (output?.translations ?? [])
    .map((t, i) => ({
      service: t.service,
      text: t.pending ? null : t.translation,
      position: i + 1,
    }))
    .filter((r): r is { service: string, text: string, position: number } => r.text !== null);
  const first = results[0];

  return (
    <ActionPanel>
      {onTranslate
        ? (
            <Action title={translateTitle} icon={Icon.Globe} onAction={onTranslate} />
          )
        : first
          ? (
              <Action.CopyToClipboard title={`Copy ${first.service}`} content={first.text} />
            )
          : query !== undefined
            ? (
                <Action.CopyToClipboard title="Copy Query" content={query} />
              )
            : null}
      <ActionPanel.Section>
        {results.map(r => (
          <Action.CopyToClipboard
            key={r.position}
            title={`Copy ${r.service}`}
            content={r.text}
            shortcut={r.position <= 9
              ? {
                  modifiers: ['ctrl'],
                  key: String(r.position) as '1',
                }
              : undefined}
          />
        ))}
        {query !== undefined && (onTranslate || first) && <Action.CopyToClipboard title="Copy Query" content={query} />}
      </ActionPanel.Section>
      {onDelete && (
        <ActionPanel.Section>
          <Action
            title="Delete Entry"
            icon={Icon.Trash}
            style={Action.Style.Destructive}
            shortcut={{ modifiers: ['ctrl'], key: 'x' }}
            onAction={onDelete}
          />
        </ActionPanel.Section>
      )}
    </ActionPanel>
  );
}

// Escape Markdown so the text is shown literally, keeping line breaks.
export function literal(text: string): string {
  return text.replace(/[\\`*_{}[\]()#+\-.!|<>~&]/g, '\\$&').replace(/\n/g, '  \n');
}
