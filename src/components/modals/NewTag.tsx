import { createSignal, createResource, Show } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { exclusive } from '../../gitActions';
import { ModalFrame } from './ModalFrame';
import { activeModal, appSettings, closeModal } from '../../stores/appStore';
import { effectiveSettings } from '../../stores/repoSettings';
import { getActiveRepo, selectedCommitSha } from '../../stores/repoStore';
import { asCommitSha } from '../graph/graphStore';
import { showToast } from '../Toast';
import { errorMessage, toastError } from '../../utils/errorHandler';
import { findHeadSha, WIP_SHA } from '../graph/graphModel';
import type { CommitDetailsInfo, CommitInfo, TagInfo } from '../../types';
import type { RemoteOutcome } from '../../utils/remotes';
import { commitSubject } from '../../utils/dialogCopy';
import { validateRefName } from '../../utils/refNames';
import { gitConfigBool, type ConfigValue } from '../../utils/gitConfig';

export function NewTag() {
  const presetSha = () => (activeModal()?.props as { sha?: string } | undefined)?.sha;
  const [name, setName] = createSignal('');
  const [touched, setTouched] = createSignal(false);
  // A preset commit reads as its short SHA (the full one was 40 characters of noise); its subject is the hint below.
  const initialSha = presetSha() ?? asCommitSha(selectedCommitSha());
  const [target, setTarget] = createSignal(initialSha?.slice(0, 7) ?? 'HEAD');
  const [presetSubject] = createResource(() => (initialSha ? { repoId: getActiveRepo()?.id, sha: initialSha } : undefined), async ({ repoId, sha }) => {
    if (!repoId) return null;
    try { return commitSubject((await invoke<CommitDetailsInfo>('cmd_get_commit_details', { repoId, sha })).message); }
    catch { return null; }
  });
  const [annotated, setAnnotated] = createSignal(false);
  const [message, setMessage] = createSignal('');
  const [push, setPush] = createSignal(false);
  const [loading, setLoading] = createSignal(false);

  const [remotes] = createResource(() => getActiveRepo()?.id, async (repoId) => {
    try { return (await invoke<[string, string][]>('cmd_list_remotes', { repoId })).map(([n]) => n); }
    catch { return [] as string[]; }
  });
  const [existing] = createResource(() => getActiveRepo()?.id, async (repoId) => {
    try { return (await invoke<TagInfo[]>('cmd_list_tags', { repoId })).map(t => t.name); }
    catch { return [] as string[]; }
  });
  const pushRemote = () => (remotes()?.includes('origin') ? 'origin' : remotes()?.[0]);
  // The subject names the preset commit only while the field still holds it.
  const showSubject = () => !!initialSha && !!presetSubject() && target().trim() === initialSha.slice(0, 7);
  // The short form only shows; a 7-character prefix can be ambiguous in a large repository, so the full SHA is sent.
  const resolvedTarget = () => (initialSha && target().trim() === initialSha.slice(0, 7) ? initialSha : target().trim());

  // Signing defaults to the "Sign tags" setting or `tag.gpgSign`; untouched, the backend decides the same way.
  const [signConfig] = createResource(() => getActiveRepo()?.id, async (repoId) => {
    try {
      const values = await invoke<ConfigValue[]>('cmd_get_git_config', { repoId, section: 'signing' });
      const get = (k: string) => values.find(v => v.key === k)?.effective ?? null;
      return { tagGpgSign: gitConfigBool(get('tag.gpgSign')), format: get('gpg.format') ?? 'openpgp' };
    } catch { return { tagGpgSign: false, format: 'openpgp' }; }
  });
  const [signChoice, setSignChoice] = createSignal<boolean | null>(null);
  const sign = () => signChoice() ?? (effectiveSettings(getActiveRepo()?.id).gpg_sign_tags || !!signConfig()?.tagGpgSign);

  const [notesBusy, setNotesBusy] = createSignal(false);
  const [notesError, setNotesError] = createSignal<string | null>(null);

  /** AI release notes for the commits since the previous tag (reachable in the history walk). */
  async function releaseNotes() {
    const r = getActiveRepo();
    if (!r || notesBusy()) return;
    setNotesBusy(true);
    setNotesError(null);
    try {
      const all = await invoke<CommitInfo[]>('cmd_list_commits', { repoId: r.id, maxCount: 5000 });
      const commits = all.filter(c => c.sha !== WIP_SHA);
      const t = resolvedTarget();
      const headSha = !t || t === 'HEAD' ? findHeadSha(all) :commits.find(c => c.sha.startsWith(t) || c.refs?.some(ref => ref.name === t))?.sha;
      if (!headSha) throw new Error(`Cannot find ${t || 'HEAD'} in the loaded history`);
      const start = commits.findIndex(c => c.sha === headSha);
      const previous = commits.slice(start + 1).find(c => c.refs?.some(ref => ref.kind === 'tag'));
      // No earlier tag: summarize from the root commit.
      const baseSha = previous?.sha ?? commits[commits.length - 1]?.sha;
      if (!baseSha || baseSha === headSha) throw new Error('No commits to summarize');
      const notes = await invoke<string>('cmd_generate_changelog', { repoId: r.id, baseSha, headSha });
      setAnnotated(true);
      setMessage(notes.trim());
    } catch (e) {
      setNotesError(errorMessage(e, 'Could not generate release notes'));
    } finally {
      setNotesBusy(false);
    }
  }

  const error = () => validateRefName(name(), 'tag')
    ?? (existing()?.includes(name().trim()) ? `A tag named “${name().trim()}” already exists` : null);
  const canCreate = () => !error() && !!target().trim() && (!annotated() || !!message().trim()) && !loading();

  // The inline error already says why when it is shown; the footer never repeats it.
  const why = () => ((touched() && error()) ? null : error() ?? (!target().trim() ? 'Enter the commit to tag' : annotated() && !message().trim() ? 'An annotated tag needs a message' : null));

  async function create() {
    setTouched(true);
    const r = getActiveRepo();
    if (!r || !canCreate()) return;
    const tag = name();
    setLoading(true);
    try {
      await exclusive(r.id, 'create tag', async () => {
        try {
          const sha = resolvedTarget();
          await invoke('cmd_create_tag', {
            repoId: r.id,
            name: tag,
            sha,
            message: annotated() ? message().trim() : null,
            sign: annotated() ? signChoice() : null,
          });
          const remote = pushRemote();
          if (push() && remote) {
            try {
              const [outcome] = await invoke<RemoteOutcome[]>('cmd_push_tag_remotes', { repoId: r.id, tag, remotes: [remote], interactive: true });
              if (outcome?.error) throw new Error(outcome.error);
              showToast(`Pushed ${tag} to ${remote}`, 'success');
            } catch (e) {
              toastError(e, `Tag ${tag} created, but push failed`);
            }
          } else {
            showToast(`Tag ${tag} created`, 'success', `on ${sha}`);
          }
          closeModal();
        } catch (e) {
          toastError(e, 'Could not create tag');
        }
      });
    } finally {
      setLoading(false);
    }
  }

  return (
    <ModalFrame
      title="New tag"
      width={460}
      busy={loading()}
      onSubmit={create}
      footer={
        <>
          <button class="btn-secondary" disabled={loading()} onClick={closeModal}>Cancel</button>
          <Show when={!loading() && why()}><span class="modal-why" id="newtag-why">{why()}</span></Show>
          <button class="btn-primary" disabled={!canCreate()} aria-busy={loading() ? 'true' : undefined} aria-describedby={!loading() && why() ? 'newtag-why' : undefined} onClick={create}>
            {loading() ? 'Creating…' : 'Create tag'}
          </button>
        </>
      }
    >
      <div class="modal-form">
        <label class="form-label" for="newtag-name">Tag name</label>
        <input
          id="newtag-name"
          class="form-input mono"
          classList={{ invalid: touched() && !!error() }}
          aria-invalid={touched() && !!error()}
          autofocus
          placeholder="v1.0.0"
          value={name()}
          onInput={e => { setName(e.currentTarget.value); setTouched(true); }}
        />
        <Show when={touched() && error()}>
          <span class="form-error" role="alert">{error()}</span>
        </Show>

        <label class="form-label" for="newtag-target">Commit</label>
        <input
          id="newtag-target"
          class="form-input mono"
          placeholder="Commit SHA, branch or HEAD"
          aria-describedby={showSubject() ? 'newtag-target-hint' : undefined}
          value={target()}
          onInput={e => setTarget(e.currentTarget.value)}
        />
        <Show when={showSubject()}>
          <p class="modal-hint" id="newtag-target-hint">{presetSubject()}</p>
        </Show>

        <div class="newtag-annotated-row">
          <label class="form-checkbox">
            <input type="checkbox" checked={annotated()} onChange={e => setAnnotated(e.currentTarget.checked)} />
            Annotated tag
          </label>
          <button
            class="btn-secondary newtag-notes-btn"
            disabled={notesBusy() || loading()}
            title="Generate release notes with AI from the commits since the previous tag"
            onClick={releaseNotes}
          >{notesBusy() ? 'Generating…' : 'Generate release notes'}</button>
        </div>
        <Show when={notesError()}>
          <span class="form-error" role="alert">{notesError()}</span>
        </Show>
        <Show when={annotated()}>
          <label class="form-label" for="newtag-message">Message</label>
          <textarea
            id="newtag-message"
            class="form-input form-textarea"
            placeholder="Release v1.0.0"
            spellcheck={appSettings().commit_spellcheck}
            value={message()}
            onInput={e => setMessage(e.currentTarget.value)}
          />
        </Show>

        {/* A lightweight tag has no tag object to carry a signature: the reason stays on the option's own line. */}
        <label class="form-checkbox form-option" title={annotated() ? undefined : 'A lightweight tag is only a name for a commit: make it annotated to sign it'}>
          <input type="checkbox" checked={annotated() && sign()} disabled={!annotated()} onChange={e => setSignChoice(e.currentTarget.checked)} />
          Sign the tag{signConfig() ? ` with ${signConfig()!.format === 'ssh' ? 'SSH' : signConfig()!.format === 'x509' ? 'X.509' : 'OpenPGP'}` : ''}
          <Show when={!annotated()}><span class="form-checkbox-note">Annotated tags only</span></Show>
        </label>

        <label class="form-checkbox form-option" title={pushRemote() ? '' : 'No remote configured'}>
          <input type="checkbox" checked={push()} disabled={!pushRemote()} onChange={e => setPush(e.currentTarget.checked)} />
          Push the tag to {pushRemote() ?? 'the remote'}
        </label>
      </div>
    </ModalFrame>
  );
}
