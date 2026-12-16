/**
 * Git utility functions
 */

/**
 * Truncate string with ellipsis
 */
export function truncate(str: string, length: number = 50): string {
  return str.length > length ? str.slice(0, length) + '…' : str;
}
