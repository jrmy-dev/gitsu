export interface Gitmoji {
  emoji: string;
  code: string;
  name: string;
}

export const GITMOJIS: Gitmoji[] = [
  { emoji: '✨', code: ':sparkles:', name: 'Introduce a new feature' },
  { emoji: '🐛', code: ':bug:', name: 'Fix a bug' },
  { emoji: '📝', code: ':memo:', name: 'Add or update documentation' },
  { emoji: '♻️', code: ':recycle:', name: 'Refactor code' },
  { emoji: '⚡', code: ':zap:', name: 'Improve performance' },
  { emoji: '✅', code: ':white_check_mark:', name: 'Add or update tests' },
  { emoji: '🔧', code: ':wrench:', name: 'Add or update configuration' },
  { emoji: '🚀', code: ':rocket:', name: 'Deploy stuff' },
  { emoji: '🎨', code: ':art:', name: 'Improve structure or format' },
  { emoji: '🔥', code: ':fire:', name: 'Remove code or files' },
  { emoji: '💄', code: ':lipstick:', name: 'Add or update the UI and style' },
  { emoji: '🚑️', code: ':ambulance:', name: 'Critical hotfix' },
  { emoji: '⬆️', code: ':arrow_up:', name: 'Upgrade dependencies' },
  { emoji: '🔖', code: ':bookmark:', name: 'Release or version tag' },
  { emoji: '⏪️', code: ':rewind:', name: 'Revert changes' },
  { emoji: '🔒️', code: ':lock:', name: 'Fix security issues' },
];

/** Case-insensitive match on the emoji, its `:code:` or its description. */
export function filterGitmojis(query: string, list: Gitmoji[] = GITMOJIS): Gitmoji[] {
  const q = query.trim().toLowerCase();
  if (!q) return list;
  return list.filter(g => g.emoji === q || g.code.includes(q) || g.name.toLowerCase().includes(q));
}
