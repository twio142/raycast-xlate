import { Buffer } from 'buffer';
import { spawn } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { environment, getPreferenceValues } from '@raycast/api';

export interface Translation { service: string, translation: string | null, error: string | null }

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

function parseOutput(stdout: string): XlateOutput | undefined {
  try {
    const out = JSON.parse(stdout) as XlateOutput;
    return Array.isArray(out?.translations)
      ? out
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Runs xlate once. Resolves with its output on exit code 0 or 1; rejects with an
 * Error whose message is meant for a failure toast otherwise.
 */
export function runXlate(query: string, source: string, target: string): Promise<XlateOutput> {
  return new Promise((resolve, reject) => {
    let settled = false;
    let timedOut = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (result: XlateOutput | Error) => {
      if (settled)
        return;
      settled = true;
      clearTimeout(timer);
      if (result instanceof Error)
        reject(result);
      else resolve(result);
    };

    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(binaryPath(), ['-s', source, '-t', target], {
        env: childEnv(),
      });
    } catch (err) {
      finish(err instanceof Error
        ? err
        : new Error(String(err)));
      return;
    }

    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    child.stdout?.on('data', chunk => stdout.push(Buffer.from(chunk)));
    child.stderr?.on('data', chunk => stderr.push(Buffer.from(chunk)));

    child.on('error', err => finish(err));
    child.on('close', (code, signal) => {
      const out = Buffer.concat(stdout).toString('utf8');
      const err = Buffer.concat(stderr).toString('utf8').trim();
      if (timedOut)
        return finish(new Error(`xlate timed out after ${TIMEOUT_MS / 1000} s`));
      if (code === 0 || code === 1) {
        const parsed = parseOutput(out);
        return finish(parsed ?? new Error(err.split('\n')[0] || 'Invalid output from xlate'));
      }
      if (code === 2)
        return finish(new Error(err.replace(/^xlate:\s*/, '') || 'xlate exited with code 2'));
      finish(new Error(signal
        ? `xlate was killed by ${signal}`
        : `xlate exited with code ${code}`));
    });

    timer = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, TIMEOUT_MS);

    // Tinycast sends stdin once, when the command starts: write the whole query in one call.
    child.stdin?.on('error', () => undefined);
    child.stdin?.end(query);
  });
}
