// Wording of the diff panel's non-text states and the counters around it.

/** 30002 -> "30,002". */
export function formatCount(n: number): string {
  return n.toLocaleString('en');
}

/** Detail line under the "Binary file" title of the diff panel. */
export function binaryNotice(): string {
  return 'No text to show';
}

export function largeDiffNotice(lines: number): string {
  return `Large diff (${formatCount(lines)} lines) hidden for performance.`;
}
