import { describe, expect, it } from 'vitest';
import { DEFAULT_PREFS, effectivePrefs, filterKey, graphFilterOf, parsePrefs, showAllRefs, smartInactiveReason } from '../components/graph/graphPrefs';

const smartOn = { ...DEFAULT_PREFS, smart: true };

describe('smart branch visibility prefs', () => {
  it('is off by default and parsed defensively', () => {
    expect(DEFAULT_PREFS.smart).toBe(false);
    expect(parsePrefs({ smart: true }).smart).toBe(true);
    expect(parsePrefs({ smart: 'yes' }).smart).toBe(false);
    expect(parsePrefs(null).smart).toBe(false);
  });

  it('solos the smart refs next to the refs the user soloed', () => {
    const p = { ...smartOn, solo: ['refs/heads/x'] };
    const e = effectivePrefs(p, ['refs/heads/feature', 'refs/remotes/origin/feature', 'refs/heads/x']);
    expect(e.solo).toEqual(['refs/heads/x', 'refs/heads/feature', 'refs/remotes/origin/feature']);
    expect(graphFilterOf(e)).toEqual({ hidden: [], solo: e.solo });
  });

  it('leaves the prefs alone when off, unknown or empty (detached HEAD)', () => {
    expect(effectivePrefs(DEFAULT_PREFS, ['refs/heads/a'])).toBe(DEFAULT_PREFS);
    expect(effectivePrefs(smartOn, null)).toBe(smartOn);
    expect(effectivePrefs(smartOn, [])).toBe(smartOn);
    expect(graphFilterOf(effectivePrefs(smartOn, []))).toBeNull();
  });

  it('changes the filter key when the current branch changes', () => {
    const a = filterKey(effectivePrefs(smartOn, ['refs/heads/a']));
    const b = filterKey(effectivePrefs(smartOn, ['refs/heads/b']));
    expect(a).not.toBe(b);
  });

  it('says why it is inactive', () => {
    expect(smartInactiveReason(DEFAULT_PREFS, null, false)).toBeNull();
    expect(smartInactiveReason(smartOn, null, false)).toMatch(/Computing/);
    expect(smartInactiveReason(smartOn, [], true)).toMatch(/detached/);
    expect(smartInactiveReason(smartOn, null, true, true)).toMatch(/Could not work out/);
    expect(smartInactiveReason(smartOn, ['refs/heads/a'], true)).toBeNull();
  });

  it('"show all refs" turns it off too', () => {
    expect(showAllRefs({ ...smartOn, hidden: ['refs/tags/'] }).smart).toBe(false);
  });
});
