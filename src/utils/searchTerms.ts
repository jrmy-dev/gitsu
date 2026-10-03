// Search suggestions derived from the repository's own history (no hardcoded examples).

const STOPWORDS = new Set([
  'about', 'after', 'again', 'also', 'into', 'from', 'have', 'more', 'only', 'over', 'some',
  'that', 'than', 'then', 'them', 'they', 'this', 'when', 'with', 'without', 'your', 'merge',
  'branch', 'remote', 'tracking', 'pull', 'request', 'commit', 'initial', 'update', 'updated',
  'feature', 'feat', 'fix', 'chore', 'docs', 'refactor', 'test', 'tests', 'style', 'perf', 'build', 'revert',
]);

/**
 * The most frequent meaningful words of recent commit subjects (≥ 4 letters, no stopwords,
 * no SHAs), most frequent first; ties keep first-seen order.
 */
export function suggestSearchTerms(subjects: string[], max = 3): string[] {
  const counts = new Map<string, number>();
  for (const subject of subjects) {
    // Drop the conventional-commit prefix ("feat(scope)!: ").
    const text = subject.replace(/^\w+(\([^)]*\))?!?:\s*/, '').toLowerCase();
    const seen = new Set<string>();
    for (const word of text.match(/[a-z][a-z0-9_-]{3,}/g) ?? []) {
      if (STOPWORDS.has(word) || /^[0-9a-f]{7,}$/.test(word) || seen.has(word)) continue;
      seen.add(word);
      counts.set(word, (counts.get(word) ?? 0) + 1);
    }
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, max)
    .map(([word]) => word);
}
