import { createSignal, createUniqueId, For, Show } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import { ModalFrame } from '../modals/ModalFrame';
import { activeModal, closeModal } from '../../stores/appStore';
import { exclusive } from '../../gitActions';
import { showToast } from '../Toast';
import { toastError } from '../../utils/errorHandler';
import { finishFlow, gitflowStatus, refreshGitflow, startFlow } from '../../repoTools/gitflow';
import {
  FLOW_KINDS, finishPlan, flowBase, flowLabel, flowNameProblem, flowPrefix, gitflowConfigProblem,
  type FlowKind, type GitFlowConfig,
} from '../../utils/repoTools';

export function GitFlowInitModal(props: { repoId: string }) {
  const initial = gitflowStatus()?.config;
  const [cfg, setCfg] = createSignal<GitFlowConfig>(initial ?? {
    main_branch: 'main', develop_branch: 'develop', feature_prefix: 'feature/', release_prefix: 'release/',
    hotfix_prefix: 'hotfix/', support_prefix: 'support/', version_tag_prefix: '',
  });
  const [busy, setBusy] = createSignal(false);
  const problem = () => gitflowConfigProblem(cfg());

  async function submit() {
    if (busy() || problem()) return;
    setBusy(true);
    try {
      await exclusive(props.repoId, 'gitflow init', async () => {
        try {
          await invoke('cmd_gitflow_init', { repoId: props.repoId, config: cfg() });
          showToast('GitFlow initialized', 'success', `${cfg().develop_branch} ← features · ${cfg().main_branch} ← releases and hotfixes`);
          closeModal();
        } catch (e) {
          toastError(e, 'Could not initialize GitFlow');
        }
      });
    } finally {
      setBusy(false);
      refreshGitflow();
    }
  }

  const field = (label: string, key: keyof GitFlowConfig, placeholder = '') => {
    const id = createUniqueId();
    return (
    <div class="flow-field">
      <label class="form-label" for={id}>{label}</label>
      <input id={id} class="form-input mono" placeholder={placeholder} value={cfg()[key]} onInput={e => setCfg(c => ({ ...c, [key]: e.currentTarget.value }))} />
    </div>
    );
  };

  return (
    <ModalFrame
      title={gitflowStatus()?.initialized ? 'GitFlow settings' : 'Initialize GitFlow'}
      width={560}
      busy={busy()}
      onSubmit={submit}
      footer={
        <>
          <button class="btn-secondary" disabled={busy()} onClick={closeModal}>Cancel</button>
          <button class="btn-primary" disabled={busy() || !!problem()} aria-busy={busy() ? 'true' : undefined} onClick={submit}>{busy() ? 'Saving…' : 'Save'}</button>
        </>
      }
    >
      <div class="modal-form">
        <div class="flow-grid">
          {field('Production branch', 'main_branch', 'main')}
          {field('Development branch', 'develop_branch', 'develop')}
          {field('Feature prefix', 'feature_prefix', 'feature/')}
          {field('Release prefix', 'release_prefix', 'release/')}
          {field('Hotfix prefix', 'hotfix_prefix', 'hotfix/')}
          {field('Support prefix', 'support_prefix', 'support/')}
          {field('Version tag prefix', 'version_tag_prefix', 'v (optional)')}
        </div>
        <Show when={problem()}><span class="form-error">{problem()}</span></Show>
        <p class="settings-hint">Stored in the repository's Git config (<code>gitflow.*</code>, the keys the git-flow tool uses). The development branch is created from the production branch when missing.</p>
      </div>
    </ModalFrame>
  );
}

export function GitFlowStartModal(props: { repoId: string }) {
  // Pairs each visible label with its field, so the field is named by it (not by its placeholder).
  const fid = createUniqueId();
  const preset = (activeModal()?.props as { kind?: FlowKind } | undefined)?.kind ?? 'feature';
  const [kind, setKind] = createSignal<FlowKind>(preset);
  const [name, setName] = createSignal('');
  const [base, setBase] = createSignal('');
  const [busy, setBusy] = createSignal(false);
  const cfg = () => gitflowStatus()?.config;
  const problem = () => (cfg() ? flowNameProblem(cfg()!, kind(), name()) : 'GitFlow is not initialized');

  async function submit() {
    if (busy() || problem()) return;
    setBusy(true);
    try {
      if (await startFlow(props.repoId, kind(), name().trim(), base().trim() || null)) closeModal();
    } finally {
      setBusy(false);
    }
  }

  return (
    <ModalFrame
      title={`Start ${kind()}`}
      width={500}
      busy={busy()}
      onSubmit={submit}
      footer={
        <>
          <button class="btn-secondary" disabled={busy()} onClick={closeModal}>Cancel</button>
          <Show when={!busy() && problem()}><span class="modal-why" id={`${fid}-why`}>{problem()}</span></Show>
          {/* A disabled button leaves the Tab order: the reason is tied to it and to the field that clears it. */}
          <button class="btn-primary" disabled={busy() || !!problem()} aria-busy={busy() ? 'true' : undefined} aria-describedby={!busy() && problem() ? `${fid}-why` : undefined} onClick={submit}>{busy() ? 'Starting…' : `Start ${kind()}`}</button>
        </>
      }
    >
      <div class="modal-form">
        <div class="wt-mode">
          <For each={FLOW_KINDS}>
            {(k) => <button class="conflict-chip" classList={{ active: kind() === k }} aria-pressed={kind() === k} onClick={() => setKind(k)}>{flowLabel(k)}</button>}
          </For>
        </div>
        <label class="form-label" for={`${fid}-name`}>{kind() === 'release' || kind() === 'hotfix' ? 'Version' : 'Name'}</label>
        <input id={`${fid}-name`} class="form-input mono" classList={{ invalid: !!name() && !!problem() }} aria-invalid={!!name() && !!problem()} aria-describedby={!busy() && problem() ? `${fid}-why` : undefined} autofocus placeholder={kind() === 'feature' ? 'login-page' : '1.2.0'} value={name()} onInput={e => setName(e.currentTarget.value)} />
        <Show when={cfg()}>
          {(c) => <p class="settings-hint">Branch <code>{flowPrefix(c(), kind())}{name().trim() || '…'}</code></p>}
        </Show>
        <label class="form-label" style="margin-top:6px" for={`${fid}-base`}>Start from</label>
        <input id={`${fid}-base`} class="form-input mono" placeholder={cfg() ? flowBase(cfg()!, kind()) : ''} value={base()} onInput={e => setBase(e.currentTarget.value)} />
        <Show when={name() && problem()}><span class="form-error" role="alert">{problem()}</span></Show>
      </div>
    </ModalFrame>
  );
}

export function GitFlowFinishModal(props: { repoId: string }) {
  // Pairs each visible label with its field, so the field is named by it (not by its placeholder).
  const fid = createUniqueId();
  const target = activeModal()?.props as { kind: FlowKind; name: string };
  const versioned = target.kind === 'release' || target.kind === 'hotfix';
  const [deleteBranch, setDeleteBranch] = createSignal(true);
  const [rebase, setRebase] = createSignal(false);
  const [tagMessage, setTagMessage] = createSignal(`${target.kind === 'release' ? 'Release' : 'Hotfix'} ${target.name}`);
  const [busy, setBusy] = createSignal(false);
  const options = () => ({ delete_branch: deleteBranch(), rebase: rebase(), tag_message: versioned ? tagMessage() : null });
  const plan = () => {
    const c = gitflowStatus()?.config;
    return c ? finishPlan(c, target.kind, target.name, options()) : [];
  };

  async function submit() {
    if (busy()) return;
    setBusy(true);
    try {
      // The modal closes either way when the finish ran: a pause opens the conflict resolver.
      if (await finishFlow(props.repoId, target.kind, target.name, options())) {
        if (activeModal()?.name === 'gitflow-finish') closeModal();
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <ModalFrame
      title={`Finish ${target.kind} ${target.name}`}
      width={540}
      busy={busy()}
      onSubmit={submit}
      footer={
        <>
          <button class="btn-secondary" disabled={busy()} onClick={closeModal}>Cancel</button>
          {/* First focus on the purpose of the dialog (a versioned finish focuses its tag message instead). */}
          <button class="btn-primary" autofocus disabled={busy()} aria-busy={busy() ? 'true' : undefined} onClick={submit}>{busy() ? 'Finishing…' : 'Finish'}</button>
        </>
      }
    >
      <div class="modal-form">
        <Show when={versioned}>
          <label class="form-label" for={`${fid}-tag`}>Tag message</label>
          <input id={`${fid}-tag`} class="form-input" autofocus value={tagMessage()} onInput={e => setTagMessage(e.currentTarget.value)} />
        </Show>
        <Show when={target.kind === 'feature'}>
          <label class="form-checkbox">
            <input type="checkbox" checked={rebase()} onChange={e => setRebase(e.currentTarget.checked)} />
            Rebase on the development branch before merging
          </label>
        </Show>
        <label class="form-checkbox" style="margin-top:8px">
          <input type="checkbox" checked={deleteBranch()} onChange={e => setDeleteBranch(e.currentTarget.checked)} />
          Delete the branch once merged
        </label>
        <div class="form-label" style="margin-top:12px">Steps</div>
        <ol class="flow-plan">
          <For each={plan()}>{(s) => <li>{s}</li>}</For>
        </ol>
        <p class="settings-hint">Your working tree must be clean. If a merge or rebase conflicts, the conflict resolver opens and the finish continues once it is resolved.</p>
      </div>
    </ModalFrame>
  );
}
