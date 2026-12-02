import type { LaunchProps } from '@raycast/api';
import type { XlateOutput } from './xlate';
import { Action, ActionPanel, getSelectedText, Icon, List, showToast, Toast } from '@raycast/api';
import { useEffect, useRef, useState } from 'react';
import { runXlate } from './xlate';

interface Args { text: string, source: string, target: string }

// Text exactly equal to this means "translate the text selected in the app Tinycast/Raycast opened over".
const SELECTION = '__SELECTION__';

type State = { status: 'running' } | { status: 'done', output: XlateOutput } | { status: 'failed', message: string };

// The text being shown on the left and its results on the right.
interface Current { text: string, from: string, to: string, state: State }

function sameLanguage(a: string, b: string): boolean {
  try {
    return Intl.getCanonicalLocales(a)[0] === Intl.getCanonicalLocales(b)[0];
  } catch {
    return a.toLowerCase() === b.toLowerCase();
  }
}

// "/<code> <text>": a language tag, then whitespace, then the text to translate.
const PREFIX = /^\s*\/([A-Z]{2,3}(?:-[A-Z0-9]{2,8})*)\s+(\S[\s\S]*)$/i;

// A code counts only if it names a known language, so "/usr something" is translated as typed.
function isLanguage(code: string): boolean {
  try {
    const [canonical] = Intl.getCanonicalLocales(code);
    return new Intl.DisplayNames(['en'], { type: 'language', fallback: 'none' }).of(canonical) !== undefined;
  } catch {
    return false;
  }
}

function targetPrefix(input: string): { target: string, text: string } | undefined {
  const match = PREFIX.exec(input);
  if (!match || !isLanguage(match[1]))
    return undefined;
  return { target: match[1], text: match[2] };
}

// "/<code>" on its own: re-translate the text already on screen into that language.
const RETARGET = /^\s*\/([A-Z]{2,3}(?:-[A-Z0-9]{2,8})*)\s*$/i;

function retarget(input: string): string | undefined {
  const match = RETARGET.exec(input);
  return match && isLanguage(match[1])
    ? match[1]
    : undefined;
}

function languageName(code: string): string {
  try {
    return new Intl.DisplayNames(['en'], { type: 'language' }).of(code) ?? code;
  } catch {
    return code;
  }
}

function errorMessage(err: unknown): string {
  return err instanceof Error
    ? err.message
    : String(err);
}

export default function Command(props: LaunchProps<{ arguments: Args }>) {
  // A blank optional argument arrives as "" (Raycast's "-" choice, or an empty Tinycast field) and means auto.
  const source = props.arguments.source || 'auto';
  const target = props.arguments.target || 'auto';

  const [resolving, setResolving] = useState(true);
  // Why there is nothing to translate at launch (e.g. no selection), shown until the first search.
  const [emptyReason, setEmptyReason] = useState<string>();
  const [current, setCurrent] = useState<Current>();
  const [searchText, setSearchText] = useState('');
  const started = useRef(false);
  // Only the latest run may update the screen.
  const runId = useRef(0);

  // Language prefixes only apply when From and To were both left empty at launch.
  const prefixesEnabled = !props.arguments.source && !props.arguments.target;

  // What Return would translate for this input, and the item title describing it.
  interface Plan { text: string, from: string, to: string, title: string, noop?: boolean }

  // Never translate when both languages are known up front and are the same language.
  function plan(input: string): Plan {
    const p = basePlan(input);
    if (!p.noop && p.from !== 'auto' && p.to !== 'auto' && sameLanguage(p.from, p.to)) {
      return { ...p, title: `Source and target are both ${languageName(p.to)}`, noop: true };
    }
    return p;
  }

  function basePlan(input: string): Plan {
    const quoted = (s: string) => `"${s.trim()}"`;
    const noop = (title: string): Plan => ({
      text: '',
      from: '',
      to: '',
      title,
      noop: true,
    });
    if (prefixesEnabled) {
      // The languages of what's on screen: xlate's answer once done, else what was requested.
      const output = current?.state.status === 'done'
        ? current.state.output
        : undefined;
      const shownFrom = output?.source_lang ?? current?.from;
      const shownTo = output?.target_lang ?? current?.to;

      if (current && /^\s*\/swap\s*$/i.test(input)) {
        const first = output?.translations.find(t => t.translation !== null)?.translation;
        if (!output || !first)
          return noop('Nothing to swap');
        if (output.source_lang === 'und')
          return noop('Can\'t swap: the source language is unknown');
        return {
          text: first,
          from: output.target_lang,
          to: output.source_lang,
          title: `Swap into ${languageName(output.source_lang)}: ${quoted(first)}`,
        };
      }

      const code = current
        ? retarget(input)
        : undefined;
      if (current && code) {
        if (shownTo && sameLanguage(shownTo, code))
          return noop(`Already translated into ${languageName(code)}`);
        if (shownFrom && sameLanguage(shownFrom, code))
          return noop(`Already in ${languageName(code)}: ${quoted(current.text)}`);
        return {
          text: current.text,
          from: current.from,
          to: code,
          title: `Into ${languageName(code)}: ${quoted(current.text)}`,
        };
      }

      const prefixed = targetPrefix(input);
      if (prefixed) {
        return {
          text: prefixed.text,
          from: source,
          to: prefixed.target,
          title: `Into ${languageName(prefixed.target)}: ${quoted(prefixed.text)}`,
        };
      }
    }
    return {
      text: input,
      from: source,
      to: target,
      title: `Translate ${quoted(input)}`,
    };
  }

  // Returns the plan, so the launch can show why nothing ran.
  function translate(input: string): Plan {
    const p = plan(input);
    const { text, from, to, noop } = p;
    if (noop)
      return p;

    const id = ++runId.current;
    setSearchText('');
    setCurrent({
      text,
      from,
      to,
      state: { status: 'running' },
    });
    runXlate(text, from, to).then(
      output => id === runId.current && setCurrent({
        text,
        from,
        to,
        state: { status: 'done', output },
      }),
      (err) => {
        if (id !== runId.current)
          return;
        const message = errorMessage(err);
        setCurrent({
          text,
          from,
          to,
          state: { status: 'failed', message },
        });
        showToast({ style: Toast.Style.Failure, title: 'Translation failed', message });
      },
    );
    return p;
  }

  useEffect(() => {
    if (started.current)
      return;
    started.current = true;

    async function resolveText(): Promise<{ text?: string, reason?: string }> {
      const arg = props.arguments.text;
      if (arg !== SELECTION)
        return { text: arg };
      try {
        return { text: await getSelectedText(), reason: 'No text selected' };
      } catch (err) {
        // Tinycast reports a missing selection as "getSelectedText (no selection) is not supported…";
        // only a missing permission is worth surfacing, everything else just means nothing to read.
        const accessibility = /accessibility/i.test(errorMessage(err));
        return {
          reason: accessibility ? 'Allow Accessibility access to read the selection' : 'No text selected',
        };
      }
    }

    // Empty text (from a deeplink, quicklink or an empty selection) never calls xlate; the user types instead.
    resolveText().then(({ text, reason }) => {
      setResolving(false);
      if (text && text.trim() !== '') {
        const p = translate(text);
        if (p.noop)
          setEmptyReason(p.title);
      } else {
        setEmptyReason(reason);
      }
    });
  }, []);

  const pending = searchText.trim();
  const output = current?.state.status === 'done'
    ? current.state.output
    : undefined;

  return (
    <List
      isLoading={resolving || current?.state.status === 'running'}
      isShowingDetail={!!current}
      filtering={false}
      searchText={searchText}
      onSearchTextChange={setSearchText}
      searchBarPlaceholder={current ? 'Type new text to translate' : 'Type text to translate'}
      selectedItemId={pending ? 'translate' : 'current'}
    >
      {!resolving && !current && !pending && (
        <List.EmptyView icon={Icon.Text} title="Type text to translate" description={emptyReason} />
      )}
      {pending && (
        <List.Item
          id="translate"
          title={plan(searchText).title}
          icon={Icon.Globe}
          detail={(
            <List.Item.Detail markdown={current
              ? detailMarkdown(current.state)
              : ''}
            />
          )}
          actions={<ResultActions onTranslate={() => translate(searchText)} current={current} output={output} />}
        />
      )}
      {current && (
        <List.Item
          id="current"
          title={current.text}
          icon={Icon.Text}
          accessories={output
            ? [
                { text: `${output.source_lang} → ${output.target_lang}` },
              ]
            : undefined}
          detail={<List.Item.Detail markdown={detailMarkdown(current.state)} />}
          actions={<ResultActions current={current} output={output} />}
        />
      )}
    </List>
  );
}

function detailMarkdown(state: State): string {
  if (state.status === 'running')
    return 'Translating…';
  if (state.status === 'failed')
    return literal(state.message);
  return state.output.translations
    .map((t, i) => {
      const body = t.translation !== null
        ? literal(t.translation)
        : `⚠ ${literal(t.error ?? 'No translation')}`;
      const label = i < 9
        ? `*${literal(t.service)} · ⌃${i + 1}*`
        : `*${literal(t.service)}*`;
      return `${body}\n\n${label}`;
    })
    .join('\n\n---\n\n');
}

// Return translates when there is typed text (onTranslate), otherwise copies the first translation.
// ⌃1–⌃9 copy the current results either way.
function ResultActions({
  onTranslate,
  current,
  output,
}: {
  onTranslate?: () => void
  current?: Current
  output?: XlateOutput
}) {
  // Keep each result's panel position, so ⌃n matches the number shown in the panel.
  const results = (output?.translations ?? [])
    .map((t, i) => ({ service: t.service, text: t.translation, position: i + 1 }))
    .filter((r): r is { service: string, text: string, position: number } => r.text !== null);
  const first = results[0];

  return (
    <ActionPanel>
      {onTranslate
        ? (
            <Action title="Translate" icon={Icon.Globe} onAction={onTranslate} />
          )
        : first
          ? (
              <Action.CopyToClipboard title={`Copy ${first.service}`} content={first.text} />
            )
          : current
            ? (
                <Action.CopyToClipboard title="Copy Query" content={current.text} />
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
        {current && (onTranslate || first) && <Action.CopyToClipboard title="Copy Query" content={current.text} />}
      </ActionPanel.Section>
    </ActionPanel>
  );
}

// Escape Markdown so the text is shown literally, keeping line breaks.
function literal(text: string): string {
  return text.replace(/[\\`*_{}[\]()#+\-.!|<>~&]/g, '\\$&').replace(/\n/g, '  \n');
}
