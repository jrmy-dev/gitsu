import { createSignal, createResource, Show } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { exclusive } from '../../gitActions';
import { ModalFrame } from './ModalFrame';
import { activeModal, closeModal } from '../../stores/appStore';
import { getActiveRepo, selectedCommitSha } from '../../stores/repoStore';
import { asCommitSha } from '../graph/graphStore';
import { showToast } from '../Toast';
import { errorMessage, toastError } from '../../utils/errorHandler';
import { findHeadSha, WIP_SHA } from '../graph/graphModel';
import type { CommitInfo } from '../../types';
import { validateRefName } from '../../utils/refNames';

export function NewTag() {
  const presetSha = () => (activeModal()?.props as { sha?: string } | undefined)?.sha;
  const [name, setName] = createSignal('');
  const [touched, setTouched] = createSignal(false);
  const [target, setTarget] = createSignal(presetSha() ?? asCommitSha(selectedCommitSha()) ?? 'HEAD');
  const [annotated, setAnnotated] = createSignal(false);
  const [message, setMessage] = createSignal('');
  const [push, setPush] = createSignal(false);
  const [loading, setLoading] = createSignal(false);

  const [remotes] = createResource(() => getActiveRepo()?.id, async (repoId) => {
    try { return (await invoke<[string, string][]>('cmd_list_remotes', { repoId })).map(([n]) => n); }
    catch { return [] as string[]; }
  });
  const pushRemote = () => (remotes()?.includes('origin') ? 'origin' : remotes()?.[0]);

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
      const t = target().trim();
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

  const error = () => validateRefName(name(), 'tag');
  const canCreate = () => !error() && !!target().trim() && (!annotated() || !!message().trim()) && !loading();

  async function create() {
    setTouched(true);
    const r = getActiveRepo();
    if (!r || !canCreate()) return;
    const tag = name();
    setLoading(true);
    try {
      await exclusive(r.id, 'create tag', async () => {
        try {
          const sha = target().trim();
          await invoke('cmd_create_tag', {
            repoId: r.id,
            name: tag,
            sha,
            message: annotated() ? message().trim() : null,
          });
          const remote = pushRemote();
          if (push() && remote) {
            try {
              await invoke('cmd_push_tags', { repoId: r.id, remote });
              showToast(`Tag ${tag} created and pushed`, 'success', `${sha} → ${remote}`);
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
      title="New Tag"
      width={460}
      busy={loading()}
      onSubmit={create}
      footer={
        <>
          <button class="btn-secondary" disabled={loading()} onClick={closeModal}>Cancel</button>
          <button class="btn-primary" disabled={!canCreate()} onClick={create}>
            {loading() ? 'Creating…' : 'Create tag'}
          </button>
        </>
      }
    >
      <div class="modal-form">
        <label class="form-label">Tag name</label>
        <input
          class="form-input mono"
          classList={{ invalid: touched() && !!error() }}
          autofocus
          placeholder="v1.0.0"
          value={name()}
          onInput={e => { setName(e.currentTarget.value); setTouched(true); }}
        />
        <Show when={touched() && error()}>
          <span class="form-error">{error()}</span>
        </Show>

        <label class="form-label" style="margin-top:12px">Commit (SHA, branch or HEAD)</label>
        <input
          class="form-input mono"
          placeholder="HEAD"
          value={target()}
          onInput={e => setTarget(e.currentTarget.value)}
        />

        <div class="newtag-annotated-row">
          <label class="form-checkbox" style="margin-top:12px">
            <input type="checkbox" checked={annotated()} onChange={e => setAnnotated(e.currentTarget.checked)} />
            Annotated tag (with message)
          </label>
          <button
            class="btn-secondary newtag-notes-btn"
            disabled={notesBusy() || loading()}
            title="Generate release notes with AI from the commits since the previous tag"
            onClick={releaseNotes}
          >{notesBusy() ? 'Generating…' : 'Release notes'}</button>
        </div>
        <Show when={notesError()}>
          <span class="form-error" role="alert">{notesError()}</span>
        </Show>
        <Show when={annotated()}>
          <textarea
            class="form-input form-textarea"
            placeholder="Release v1.0.0"
            value={message()}
            onInput={e => setMessage(e.currentTarget.value)}
          />
        </Show>

        <label class="form-checkbox" style="margin-top:8px" title={pushRemote() ? '' : 'No remote configured'}>
          <input type="checkbox" checked={push()} disabled={!pushRemote()} onChange={e => setPush(e.currentTarget.checked)} />
          Push tags to {pushRemote() ?? 'remote'}
        </label>
      </div>
    </ModalFrame>
  );
}
