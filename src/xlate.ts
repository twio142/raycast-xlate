import { Buffer } from 'buffer';
import { spawn } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { environment, getPreferenceValues } from '@raycast/api';

// While a run streams, `pending` marks a service that hasn't finished yet and `draft` holds its text so far.
// Both are absent once the service has finished, and in history entries.
export interface Translation {
  service: string
  translation: string | null
  error: string | null
  pending?: boolean
  draft?: string
}

export interface XlateOutput {
  source_lang: string
  target_lang: string
  translations: Translation[]
}

interface Prefs {
  deeplApiKey?: string
  googleApiKey?: string
  youdaoAppId?: string
  youdaoAppSecret?: string
  openaiApiKey?: string
}

const PREFERENCE_ENV: [keyof Prefs, string][] = [
  ['deeplApiKey', 'DEEPL_API_KEY'],
  ['googleApiKey', 'GOOGLE_API_KEY'],
  ['youdaoAppId', 'YOUDAO_APP_ID'],
  ['youdaoAppSecret', 'YOUDAO_APP_SECRET'],
  ['openaiApiKey', 'OPENAI_API_KEY'],
];

const TIMEOUT_MS = 30_000;

// The bundled binary may lose its executable bit when the extension is copied.
function binaryPath(): string {
  const bin = path.join(environment.assetsPath, 'xlate');
  try {
    fs.accessSync(bin, fs.constants.X_OK);
  } catch {
    fs.chmodSync(bin, 0o755);
  }
  return bin;
}

// HOME is set explicitly so xlate always finds settings.json and its history file.
// Non-empty API key preferences override the same fields in settings.json.
function childEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: process.env.HOME || os.homedir() };
  const prefs = getPreferenceValues<Prefs>();
  for (const [pref, name] of PREFERENCE_ENV) {
    const value = prefs[pref]?.trim();
    if (value)
      env[name] = value;
  }
  return env;
}

type StreamEvent
  = | { type: 'start', source_lang: string, target_lang: string, services: string[] }
    | { type: 'delta', service: string, text: string }
    | { type: 'result', service: string, translation: string | null, error: string | null };

/**
 * Collects `xlate --stream` events into an XlateOutput. Services keep the order `start` listed them in,
 * so a service's position (and its ⌃n) never changes while results arrive in finish order.
 */
export class StreamState {
  private pending = Buffer.alloc(0);
  private langs?: { source_lang: string, target_lang: string };
  private services: { service: string, translation: string | null, error: string | null, draft: string, done: boolean }[] = [];

  get started(): boolean {
    return this.langs !== undefined;
  }

  // Lines are cut on the \n byte before decoding: Node may split a UTF-8 character across chunks.
  // Returns whether anything changed.
  push(chunk: Buffer): boolean {
    this.pending = Buffer.concat([this.pending, chunk]);
    let changed = false;
    let start = 0;
    let newline = this.pending.indexOf(0x0A);
    while (newline !== -1) {
      changed = this.apply(this.pending.subarray(start, newline).toString('utf8')) || changed;
      start = newline + 1;
      newline = this.pending.indexOf(0x0A, start);
    }
    this.pending = this.pending.subarray(start);
    return changed;
  }

  // A last event without its newline still counts.
  flush(): boolean {
    const line = this.pending.toString('utf8');
    this.pending = Buffer.alloc(0);
    return this.apply(line);
  }

  private apply(line: string): boolean {
    let event: StreamEvent;
    try {
      event = JSON.parse(line) as StreamEvent;
    } catch {
      return false;
    }
    if (event?.type === 'start') {
      if (this.started || !Array.isArray(event.services))
        return false;
      this.langs = { source_lang: event.source_lang, target_lang: event.target_lang };
      this.services = event.services.map(service => ({
        service,
        translation: null,
        error: null,
        draft: '',
        done: false,
      }));
      return true;
    }
    // Events for a service `start` didn't list, or after its result, are ignored.
    const s = this.services.find(s => s.service === (event as { service?: unknown })?.service);
    if (!s || s.done)
      return false;
    if (event.type === 'delta' && typeof event.text === 'string') {
      s.draft += event.text;
      return true;
    }
    if (event.type === 'result') {
      // The final translation replaces the deltas; an error discards them.
      s.translation = event.error
        ? null
        : (event.translation ?? null);
      s.error = event.error ?? null;
      s.draft = '';
      s.done = true;
      return true;
    }
    return false;
  }

  // A fresh object each time, so React sees the change. With `unfinished`, services still running
  // get that error instead of their draft.
  output(unfinished?: string): XlateOutput | undefined {
    if (!this.langs)
      return undefined;
    return {
      ...this.langs,
      translations: this.services.map(s => s.done
        ? { service: s.service, translation: s.translation, error: s.error }
        : unfinished !== undefined
          ? { service: s.service, translation: null, error: unfinished }
          : {
              service: s.service,
              translation: null,
              error: null,
              pending: true,
              draft: s.draft || undefined,
            }),
    };
  }
}

/**
 * Why a run did not resolve. `output` is set when xlate had started, with finished results kept
 * and unfinished ones marked as failed, so they can stay on screen.
 */
export class XlateError extends Error {
  readonly reason: 'failed' | 'timeout' | 'stopped';
  readonly output?: XlateOutput;

  constructor(message: string, reason: 'failed' | 'timeout' | 'stopped', output?: XlateOutput) {
    super(message);
    this.reason = reason;
    this.output = output;
  }
}

export interface XlateRun {
  // Resolves on exit code 0 or 1; rejects with an XlateError otherwise.
  done: Promise<XlateOutput>
  // Kills xlate. `done` then rejects with reason 'stopped', which callers ignore.
  stop: () => void
}

const TOO_OLD = 'The bundled xlate is too old: rebuild it from ../xlate';
const STOPPED_EARLY = 'xlate stopped before this service finished';

/**
 * Runs `xlate --stream` once. `onUpdate` gets the output so far each time an event changes it,
 * starting with xlate's `start` event.
 */
export function runXlate(
  query: string,
  source: string,
  target: string,
  onUpdate?: (output: XlateOutput) => void,
): XlateRun {
  let settled = false;
  let stopped = false;
  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let child: ReturnType<typeof spawn> | undefined;
  let resolve!: (output: XlateOutput) => void;
  let reject!: (err: XlateError) => void;
  const done = new Promise<XlateOutput>((res, rej) => {
    resolve = res;
    reject = rej;
  });

  const finish = (result: XlateOutput | XlateError) => {
    if (settled)
      return;
    settled = true;
    clearTimeout(timer);
    if (result instanceof XlateError)
      reject(result);
    else resolve(result);
  };

  // Mark the run as stopped before killing, so the `close` that follows is recognised.
  const stop = () => {
    if (settled || stopped)
      return;
    stopped = true;
    clearTimeout(timer);
    child?.kill();
  };

  try {
    child = spawn(binaryPath(), ['--stream', '-s', source, '-t', target], {
      env: childEnv(),
    });
  } catch (err) {
    finish(new XlateError(err instanceof Error
      ? err.message
      : String(err), 'failed'));
    return { done, stop };
  }

  const state = new StreamState();
  const stderr: Buffer[] = [];
  child.stdout?.on('data', (chunk) => {
    if (state.push(Buffer.from(chunk)) && !stopped && !settled)
      onUpdate?.(state.output()!);
  });
  child.stderr?.on('data', chunk => stderr.push(Buffer.from(chunk)));

  const crashed = (message: string) => finish(new XlateError(message, 'failed', state.output(STOPPED_EARLY)));

  child.on('error', err => stopped || timedOut
    ? undefined
    : crashed(err.message));
  // Tinycast sets `code` as well as `signal` when xlate is killed (code=15 signal=SIGTERM),
  // so the run's own flags and `signal` are checked before `code` means an exit code.
  child.on('close', (code, signal) => {
    state.flush();
    const err = Buffer.concat(stderr).toString('utf8').trim();
    if (stopped)
      return finish(new XlateError('xlate was stopped', 'stopped'));
    if (timedOut) {
      return finish(new XlateError(
        `xlate timed out after ${TIMEOUT_MS / 1000} s`,
        'timeout',
        state.output(`No result after ${TIMEOUT_MS / 1000} s`),
      ));
    }
    if (signal)
      return crashed(`xlate was killed by ${signal}`);
    if (code === 0 || code === 1) {
      const output = state.output(STOPPED_EARLY);
      return finish(output ?? new XlateError(err.split('\n')[0] || 'Invalid output from xlate', 'failed'));
    }
    if (code === 2) {
      return crashed(/unknown flag: --stream\b/.test(err)
        ? TOO_OLD
        : err.replace(/^xlate:\s*/, '') || 'xlate exited with code 2');
    }
    crashed(`xlate exited with code ${code}`);
  });

  timer = setTimeout(() => {
    timedOut = true;
    child?.kill();
  }, TIMEOUT_MS);

  // Tinycast sends stdin once, when the command starts: write the whole query in one call.
  child.stdin?.on('error', () => undefined);
  child.stdin?.end(query);

  return { done, stop };
}
