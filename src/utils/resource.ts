import type { Resource } from 'solid-js';

/**
 * Value of a resource, or undefined while it is loading or after it failed.
 * Reading an errored resource throws, which reaches the app error boundary and replaces the whole window.
 */
export function settled<T>(r: Resource<T>): T | undefined {
  return r.error ? undefined : r();
}
