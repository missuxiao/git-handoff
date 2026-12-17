export function language(): 'zh' | 'en' {
  const env = process.env.LC_ALL || process.env.LC_MESSAGES || process.env.LANG;
  const locale = env && !/^(C|POSIX)(\.|$)/i.test(env) ? env : Intl.DateTimeFormat().resolvedOptions().locale;
  return /^zh(?:[-_.]|$)/i.test(locale) ? 'zh' : 'en';
}

export function display(value: string): string {
  return JSON.stringify(value).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, c => `\\u{${c.codePointAt(0)!.toString(16)}}`);
}
