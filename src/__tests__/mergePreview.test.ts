import { describe, it, expect } from 'vitest';
import { mergePreview } from '../utils/mergePreview';

// a <- b <- c (main) ; b <- d <- e (feature) ; c + e -> m (merged)
const graph = [
  { sha: 'm', parents: ['c', 'e'] },
  { sha: 'e', parents: ['d'] },
  { sha: 'd', parents: ['b'] },
  { sha: 'c', parents: ['b'] },
  { sha: 'b', parents: ['a'] },
  { sha: 'a', parents: [] },
];

describe('mergePreview', () => {
  it('counts incoming commits of a diverged branch', () => {
    expect(mergePreview(graph, 'c', 'e')).toEqual({ incoming: 2, fastForward: false });
  });

  it('detects a fast-forward', () => {
    expect(mergePreview(graph, 'b', 'e')).toEqual({ incoming: 2, fastForward: true });
  });

  it('reports up to date when the source is already merged', () => {
    expect(mergePreview(graph, 'm', 'e')).toEqual({ incoming: 0, fastForward: false });
  });

  it('is unknown when a tip or part of the history is not loaded', () => {
    expect(mergePreview(graph, 'zz', 'e')).toBeNull();
    expect(mergePreview([{ sha: 'x', parents: ['missing'] }, { sha: 'y', parents: [] }], 'y', 'x')).toBeNull();
  });
});
