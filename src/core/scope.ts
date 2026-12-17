// Repository-relative Git names, never OS paths, Git pathspecs or glob patterns.
function literalPath(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 &&
    !/[\\:*?\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value) &&
    value.split('/').every(part => part !== '' && part !== '.' && part !== '..');
}

export function normalizeScopes(input: readonly string[]): string[] {
  const paths = input.map(value => value.replace(/\/$/, ''));
  if (!paths.every(literalPath)) {
    throw new Error('范围请用仓库根目录下的相对路径 / Use literal repo-relative paths such as --scope src/login.');
  }
  return [...new Set(paths)];
}

export function validStoredScopes(value: unknown): value is string[] {
  return Array.isArray(value) && value.length > 0 && value.every(literalPath) && new Set(value).size === value.length;
}

export function outsideScope(paths: Set<string>, scopes: string[]): string[] {
  return [...paths].filter(path => !scopes.some(scope => path === scope || path.startsWith(`${scope}/`))).sort();
}
