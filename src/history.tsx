import type { XlateOutput } from './xlate';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { clearSearchBar, Color, Icon, List, showToast, Toast } from '@raycast/api';
import { useEffect, useRef, useState } from 'react';
import { isSwap, languageName, retarget, sameLanguage } from './lang';
import { ResultActions, translationsMarkdown } from './results';
import { runXlate, XlateError } from './xlate';

// One line of xlate's history.jsonl: the xlate output plus when and what was translated.
// `id` is the line number, which stays the same across reloads because xlate only appends.
interface Entry extends XlateOutput { id: string, time: string, query: string }

// The same lookup xlate itself does for its history file.
function historyPath(): string {
  const home = process.env.HOME || os.homedir();
  const dataHome = process.env.XDG_DATA_HOME || path.join(home, '.local', 'share');
  return path.join(dataHome, 'xlate', 'history.jsonl');
}

function parseLine(line: string, index: number): Entry | undefined {
  try {
    const entry = JSON.parse(line) as Entry;
    return typeof entry?.query === 'string' && Array.isArray(entry.translations)
      ? {
          ...entry,
          id: String(index),
        }
      : undefined;
  } catch {
    return undefined;
  }
}

// Newest first. A missing file (nothing translated yet, or history turned off) is an empty list.
async function readHistory(): Promise<Entry[]> {
  let raw: string;
  try {
    raw = await fs.readFile(historyPath(), 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT')
      return [];
    throw err;
  }
  return raw
    .split('\n')
    .map(parseLine)
    .filter((e): e is Entry => e !== undefined)
    .reverse();
}

function sameEntry(a: Pick<Entry, 'time' | 'query'>, b: Pick<Entry, 'time' | 'query'>): boolean {
  return a.time === b.time && a.query === b.query;
}

// Removes the entry's line from the history file. The line number is checked against the entry's
// contents first, so a file changed since it was read never loses the wrong line.
async function deleteFromHistory(entry: Entry): Promise<void> {
  const file = historyPath();
  const lines = (await fs.readFile(file, 'utf8')).split('\n');
  const index = Number(entry.id);
  const found = parseLine(lines[index] ?? '', index);
  if (!found || !sameEntry(found, entry))
    throw new Error('The history file changed since it was read');
  lines.splice(index, 1);
  // Write a sibling file and rename it over the original, so a failed write leaves history intact.
  const tmp = `${file}.${process.pid}.tmp`;
  await fs.writeFile(tmp, lines.join('\n'), 'utf8');
  await fs.rename(tmp, file);
}

function formatTime(time: string): string {
  const date = new Date(time);
  return Number.isNaN(date.getTime())
    ? time
    : date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

function errorMessage(err: unknown): string {
  return err instanceof Error
    ? err.message
    : String(err);
}

// What Return would run on the selected entry, and a short label for it.
interface Plan { text: string, from: string, to: string, label: string, noop?: boolean }

// `/<code>` re-translates the entry's text; `/swap` translates its first result back.
// Returns undefined when the input is not one of these commands.
function plan(entry: Entry, input: string): Plan | undefined {
  const noop = (label: string): Plan => ({
    text: '',
    from: '',
    to: '',
    label,
    noop: true,
  });

  if (isSwap(input)) {
    const first = entry.translations.find(t => t.translation !== null)?.translation;
    if (!first)
      return noop('Nothing to swap');
    if (entry.source_lang === 'und')
      return noop('Can\'t swap: the source language is unknown');
    return {
      text: first,
      from: entry.target_lang,
      to: entry.source_lang,
      label: `Swap into ${languageName(entry.source_lang)}`,
    };
  }

  const code = retarget(input);
  if (!code)
    return undefined;
  if (sameLanguage(entry.target_lang, code))
    return noop(`Already translated into ${languageName(code)}`);
  if (entry.source_lang !== 'und' && sameLanguage(entry.source_lang, code))
    return noop(`Already in ${languageName(code)}`);
  return {
    text: entry.query,
    from: entry.source_lang === 'und'
      ? 'auto'
      : entry.source_lang,
    to: code,
    label: `Into ${languageName(code)}`,
  };
}

// The translation running from this command, shown at the top while its results arrive.
interface Pending { query: string, output?: XlateOutput }

const PENDING_ID = 'pending';

// A "/" with no space after it may be the start of a command: keep the list (and the selection) as is.
const COMMANDISH = /^\s*\/\S*\s*$/;

function matches(entry: Entry, needle: string): boolean {
  return entry.query.toLowerCase().includes(needle)
    || entry.translations.some(t => t.translation?.toLowerCase().includes(needle));
}

export default function Command() {
  const [entries, setEntries] = useState<Entry[]>();
  const [error, setError] = useState<string>();
  const [searchText, setSearchText] = useState('');
  const [selectedId, setSelectedId] = useState<string>();
  const [running, setRunning] = useState(false);
  const runningRef = useRef(false);
  const [pending, setPending] = useState<Pending>();

  useEffect(() => {
    readHistory().then(setEntries, (err) => {
      setError(errorMessage(err));
      setEntries([]);
    });
  }, []);

  const needle = searchText.trim().toLowerCase();
  const visible = !entries || !needle || COMMANDISH.test(searchText)
    ? entries
    : entries.filter(e => matches(e, needle));

  async function run(p: Plan) {
    if (runningRef.current)
      return;
    runningRef.current = true;
    setRunning(true);
    const previousId = selectedId;
    // Tinycast ignores a changed searchText or selectedItemId prop. clearSearchBar empties the field
    // and scrolls to the top, where the pending entry is; the props cover Raycast.
    clearSearchBar({ forceScrollToTop: true }).catch(() => undefined);
    setSearchText('');
    setPending({ query: p.text });
    setSelectedId(PENDING_ID);
    const toast = await showToast({ style: Toast.Style.Animated, title: `${p.label}…` });
    try {
      const output = await runXlate(p.text, p.from, p.to, partial => setPending({ query: p.text, output: partial })).done;
      // The pending item stays until the reloaded entry replaces it, so the selection never points at nothing.
      const before = entries?.length ?? 0;
      let next = await readHistory().catch(() => entries ?? []);
      // With history turned off, xlate wrote nothing: show the result anyway, for this session.
      if (next.length <= before) {
        next = [
          {
            ...output,
            id: `new-${Date.now()}`,
            time: new Date().toISOString(),
            query: p.text,
          },
          ...(entries ?? []),
        ];
      }
      setPending(undefined);
      setEntries(next);
      setSelectedId(next[0].id);
      toast.hide();
    } catch (err) {
      setPending(undefined);
      toast.style = Toast.Style.Failure;
      if (err instanceof XlateError && err.reason === 'timeout') {
        toast.title = 'Translation timed out';
        // A killed xlate writes no history: keep the finished results for this session so they can be copied.
        const output = err.output;
        if (output) {
          const id = `new-${Date.now()}`;
          setEntries(prev => [
            {
              ...output,
              id,
              time: new Date().toISOString(),
              query: p.text,
            },
            ...(prev ?? []),
          ]);
          setSelectedId(id);
          return;
        }
      } else {
        toast.title = 'Translation failed';
        toast.message = errorMessage(err);
      }
      setSelectedId(previousId);
    } finally {
      runningRef.current = false;
      setRunning(false);
    }
  }

  // Entries kept only for this session (ids starting with "new-") are not in the file: they just leave the list.
  async function remove(entry: Entry) {
    const list = visible ?? [];
    const at = list.findIndex(e => e.id === entry.id);
    // Select the next older entry, or the newer one when the last is deleted.
    const neighbor = list[at + 1] ?? list[at - 1];
    try {
      let next: Entry[];
      if (entry.id.startsWith('new-')) {
        next = (entries ?? []).filter(e => e.id !== entry.id);
      } else {
        await deleteFromHistory(entry);
        // Line numbers after the deleted one shift: reload, then keep the session-only entries on top.
        const kept = (entries ?? []).filter(e => e.id.startsWith('new-'));
        next = [...kept, ...await readHistory()];
      }
      setEntries(next);
      setSelectedId(neighbor && next.find(e => sameEntry(e, neighbor))?.id);
      await showToast({ style: Toast.Style.Success, title: 'Entry deleted' });
    } catch (err) {
      await showToast({ style: Toast.Style.Failure, title: 'Can\'t delete entry', message: errorMessage(err) });
    }
  }

  return (
    <List
      isLoading={entries === undefined || running}
      isShowingDetail={!!visible?.length || !!pending}
      filtering={false}
      searchText={searchText}
      onSearchTextChange={setSearchText}
      selectedItemId={selectedId}
      onSelectionChange={id => id && setSelectedId(id)}
      searchBarPlaceholder="Search translation history"
    >
      <List.EmptyView
        icon={error ? Icon.Warning : Icon.Clock}
        title={error
          ? 'Can\'t read history'
          : entries?.length
            ? 'No matching translations'
            : 'No translation history'}
        description={error}
      />
      {pending && (
        <List.Item
          key={PENDING_ID}
          id={PENDING_ID}
          title={pending.query}
          icon={Icon.Text}
          accessories={pending.output
            ? [
                { text: `${pending.output.source_lang} → ${pending.output.target_lang}` },
              ]
            : undefined}
          detail={(
            <List.Item.Detail markdown={pending.output
              ? translationsMarkdown(pending.output)
              : 'Translating…'}
            />
          )}
          actions={<ResultActions query={pending.query} output={pending.output} />}
        />
      )}
      {visible?.map((entry) => {
        const p = entry.id === selectedId
          ? plan(entry, searchText)
          : undefined;
        return (
          <List.Item
            key={entry.id}
            id={entry.id}
            title={entry.query}
            icon={Icon.Text}
            accessories={p
              ? [
                  {
                    tag: {
                      value: p.noop
                        ? p.label
                        : `↵ ${p.label}`,
                      color: p.noop ? Color.SecondaryText : Color.Blue,
                    },
                  },
                ]
              : [
                  {
                    text: `${entry.source_lang} → ${entry.target_lang}`,
                    tooltip: formatTime(entry.time),
                  },
                ]}
            detail={<List.Item.Detail markdown={translationsMarkdown(entry)} />}
            actions={(
              <ResultActions
                onTranslate={p && !p.noop
                  ? () => run(p)
                  : undefined}
                translateTitle={p?.label}
                query={entry.query}
                output={entry}
                // Not while translating: run() counts entries to tell whether xlate wrote history.
                onDelete={running
                  ? undefined
                  : () => remove(entry)}
              />
            )}
          />
        );
      })}
    </List>
  );
}
