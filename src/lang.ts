export function sameLanguage(a: string, b: string): boolean {
  try {
    return Intl.getCanonicalLocales(a)[0] === Intl.getCanonicalLocales(b)[0];
  } catch {
    return a.toLowerCase() === b.toLowerCase();
  }
}

// A code counts only if it names a known language, so "/usr something" is translated as typed.
export function isLanguage(code: string): boolean {
  try {
    const [canonical] = Intl.getCanonicalLocales(code);
    return new Intl.DisplayNames(['en'], { type: 'language', fallback: 'none' }).of(canonical) !== undefined;
  } catch {
    return false;
  }
}

// "/<code>" on its own: re-translate the text already on screen into that language.
const RETARGET = /^\s*\/([A-Z]{2,3}(?:-[A-Z0-9]{2,8})*)\s*$/i;

export function retarget(input: string): string | undefined {
  const match = RETARGET.exec(input);
  return match && isLanguage(match[1])
    ? match[1]
    : undefined;
}

// "/swap" on its own: translate the first result back into the source language.
export function isSwap(input: string): boolean {
  return /^\s*\/swap\s*$/i.test(input);
}

export function languageName(code: string): string {
  try {
    return new Intl.DisplayNames(['en'], { type: 'language' }).of(code) ?? code;
  } catch {
    return code;
  }
}
