import type { LaunchProps } from '@raycast/api';
import type { XlateOutput, XlateRun } from './xlate';
import { clearSearchBar, getSelectedText, Icon, List, showToast, Toast } from '@raycast/api';
import { useEffect, useRef, useState } from 'react';
import { isLanguage, isSwap, languageName, retarget, sameLanguage } from './lang';
import { literal, ResultActions, translationsMarkdown } from './results';
import { runXlate, XlateError } from './xlate';

interface Args { text: string, source: string, target: string }

// Text exactly equal to this means "translate the text selected in the app Tinycast/Raycast opened over".
const SELECTION = '__SELECTION__';

// While running, `output` is what xlate has reported so far. After a timeout or a crash once xlate
// had started, it keeps the finished results.
type State
  = | { status: 'running', output?: XlateOutput }
    | { status: 'done', output: XlateOutput }
    | { status: 'failed', message: string, output?: XlateOutput };

// The text being shown on the left and its results on the right.
interface Current { text: string, from: string, to: string, state: State }

// "/<code> <text>": a language tag, then whitespace, then the text to translate.
const PREFIX = /^\s*\/([A-Z]{2,3}(?:-[A-Z0-9]{2,8})*)\s+(\S[\s\S]*)$/i;

function targetPrefix(input: string): { target: string, text: string } | undefined {
  const match = PREFIX.exec(input);
  if (!match || !isLanguage(match[1]))
    return undefined;
  return { target: match[1], text: match[2] };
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
  const run = useRef<XlateRun>(undefined);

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
      // The languages of what's on screen: xlate's answer once known, else what was requested.
      const output = current?.state.output;
      const shownFrom = output?.source_lang ?? current?.from;
      const shownTo = output?.target_lang ?? current?.to;

      if (current && isSwap(input)) {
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

    // Stop the running xlate first: a stopped run writes no history and is never shown.
    run.current?.stop();
    const id = ++runId.current;
    // Tinycast ignores a changed searchText prop; clearSearchBar empties the field there too.
    if (searchText)
      clearSearchBar().catch(() => undefined);
    setSearchText('');
    setCurrent({
      text,
      from,
      to,
      state: { status: 'running' },
    });
    run.current = runXlate(text, from, to, (output) => {
      if (id === runId.current) {
        setCurrent({
          text,
          from,
          to,
          state: { status: 'running', output },
        });
      }
    });
    run.current.done.then(
      output => id === runId.current && setCurrent({
        text,
        from,
        to,
        state: { status: 'done', output },
      }),
      (err) => {
        if (id !== runId.current || (err instanceof XlateError && err.reason === 'stopped'))
          return;
        const message = errorMessage(err);
        setCurrent({
          text,
          from,
          to,
          state: {
            status: 'failed',
            message,
            output: err instanceof XlateError
              ? err.output
              : undefined,
          },
        });
        if (err instanceof XlateError && err.reason === 'timeout')
          showToast({ style: Toast.Style.Failure, title: 'Translation timed out' });
        else showToast({ style: Toast.Style.Failure, title: 'Translation failed', message });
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
  // Partial while running; ResultActions only offers the finished results.
  const output = current?.state.output;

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
          actions={<ResultActions onTranslate={() => translate(searchText)} query={current?.text} output={output} />}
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
          actions={<ResultActions query={current.text} output={output} />}
        />
      )}
    </List>
  );
}

// Until xlate reports its services there is one `Translating…`; after that, one block per service.
function detailMarkdown(state: State): string {
  if (state.output)
    return translationsMarkdown(state.output);
  if (state.status === 'failed')
    return literal(state.message);
  return 'Translating…';
}
