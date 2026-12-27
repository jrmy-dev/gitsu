// Pure helpers of the "Move tag" flow (dialog validation and wording).

/** Why the dialog cannot move the tag yet, or null when it can. */
export function moveTagBlocker(name: string, target: string, existing: readonly string[]): string | null {
  const tag = name.trim();
  if (!tag) return 'Choose the tag to move';
  if (!existing.includes(tag)) return `There is no tag named ${tag}`;
  if (!target.trim()) return 'Enter the commit to move it to';
  return null;
}

/** What a remote that already has the moved tag is asked: the remote is named, the force push spelled out. */
export function moveTagRemotePrompt(tag: string, remote: string, remoteSha: string, remoteCommit?: string | null) {
  // An annotated tag's own id is not what people compare: show the commit it resolves to.
  const shown = (remoteCommit || remoteSha).slice(0, 7);
  return {
    title: `Update tag “${tag}” on ${remote}?`,
    // What the remote holds leads ("The remote …": a lowercase remote name must not start the sentence); the
    // consequence of the force push follows as a quieter paragraph.
    message: `The remote ${remote} still has ${tag} at ${remoteCommit ? 'commit ' : ''}${shown}.\nForce pushing moves the tag for everyone who uses ${remote}. Clones that already fetched it keep the old commit until they replace it by hand.`,
    confirmLabel: `Force push to ${remote}`,
  };
}

/** Confirmation of saving a tag message: an annotated tag is re-created, a lightweight one becomes annotated. */
export function tagRewritePrompt(tag: { name: string; annotated: boolean; signed: boolean; target_sha: string }, signNow: boolean) {
  const target = tag.target_sha.slice(0, 7);
  if (!tag.annotated) {
    return {
      title: `Make “${tag.name}” an annotated tag?`,
      // A consequence line, then what happens on remotes as a quieter second paragraph.
      message: `The lightweight tag is replaced by an annotated tag on the same commit, ${target}, with your message${signNow ? ', signed' : ''} and you as tagger.\nRemotes keep the lightweight tag until you force push this one, or delete it there and push again.`,
      confirmLabel: 'Create annotated tag',
    };
  }
  return {
    title: `Re-create tag “${tag.name}”?`,
    message: `The tag is replaced by a new one on the same commit, ${target}, with your message${signNow ? ', signed' : tag.signed ? ', unsigned' : ''} and you as tagger.\nRemotes keep the old tag until you force push this one, or delete it there and push again.`,
    confirmLabel: 'Re-create tag',
  };
}
