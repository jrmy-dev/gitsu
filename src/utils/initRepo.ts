// Pure helpers of the "New repository" dialog (mirrors of the backend's validation, so errors
// show while typing).

/** Selected templates first (in selection order), then the others matching `query`. */
export function filterTemplates(all: string[], query: string, selected: string[]): string[] {
  const q = query.trim().toLowerCase();
  const rest = all.filter(t => !selected.includes(t) && (!q || t.toLowerCase().includes(q)));
  rest.sort((a, b) => {
    // Names starting with the query come before mere substring matches.
    const pa = q && a.toLowerCase().startsWith(q) ? 0 : 1;
    const pb = q && b.toLowerCase().startsWith(q) ? 0 : 1;
    return pa - pb || a.localeCompare(b, undefined, { sensitivity: 'base' });
  });
  return [...selected.filter(t => all.includes(t)), ...rest];
}

/** Adds or removes `id`, keeping the order in which templates were picked. */
export function toggleTemplate(selected: string[], id: string): string[] {
  return selected.includes(id) ? selected.filter(t => t !== id) : [...selected, id];
}

const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i;

/** Why `name` cannot be a folder on every platform, or null. */
export function folderNameError(name: string): string | null {
  const n = name.trim();
  if (!n) return 'Enter a repository name';
  if (n === '.' || n === '..' || n.endsWith('.')) return `'${n}' cannot be used as a folder name`;
  // eslint-disable-next-line no-control-regex
  if (/[<>:"/\\|?*\u0000-\u001f]/.test(n)) return 'The name cannot contain < > : " / \\ | ? * or control characters';
  if (RESERVED.test(n)) return `'${n}' is a reserved name on Windows`;
  return null;
}

/** Why GitHub / GitLab would refuse `name` as a repository name, or null. */
export function remoteRepoNameError(name: string): string | null {
  if (!name || name.length > 100 || name === '.' || name === '..' || name.startsWith('-') || !/^[A-Za-z0-9._-]+$/.test(name)) {
    return "Use letters, digits, '.', '_' and '-' for a repository created on GitHub or GitLab";
  }
  return null;
}
