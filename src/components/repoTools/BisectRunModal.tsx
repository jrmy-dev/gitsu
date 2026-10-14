import { createSignal } from 'solid-js';
import { ModalFrame } from '../modals/ModalFrame';
import { closeModal } from '../../stores/appStore';
import { bisectRun, parseTimeoutSecs, runBisectCommand } from '../../repoTools/bisectRun';

export function BisectRunModal(props: { repoId: string }) {
  const previous = bisectRun();
  const [command, setCommand] = createSignal(previous?.repoId === props.repoId ? previous.command : '');
  const [timeout, setTimeoutSecs] = createSignal('');
  const timeoutSecs = () => parseTimeoutSecs(timeout());

  function submit() {
    const cmd = command().trim();
    if (!cmd || timeoutSecs() === undefined) return;
    closeModal();
    void runBisectCommand(props.repoId, cmd, timeoutSecs() ?? null);
  }

  return (
    <ModalFrame
      title="Run bisect automatically"
      subtitle="Like git bisect run"
      width={520}
      onSubmit={submit}
      footer={
        <>
          <button class="btn-secondary" onClick={closeModal}>Cancel</button>
          <button class="btn-primary" disabled={!command().trim() || timeoutSecs() === undefined} onClick={submit}>Run</button>
        </>
      }
    >
      <div class="modal-form">
        <label class="form-label">Command or script testing the checked-out commit</label>
        <input class="form-input mono" autofocus placeholder="npm test" value={command()} onInput={e => setCommand(e.currentTarget.value)} />
        <p class="settings-hint">
          Runs in the working tree (through cmd on Windows, sh elsewhere and inside WSL) on each commit the bisect checks out.
          Exit code 0 marks the commit good, 125 skips it, 1–127 mark it bad; 128 and above stop the run. The command must not leave tracked files modified.
        </p>
        <label class="form-label">Time limit per commit, in seconds (optional)</label>
        <input class="form-input mono" inputMode="numeric" placeholder="No limit" value={timeout()} onInput={e => setTimeoutSecs(e.currentTarget.value)} />
        <p class="settings-hint" classList={{ 'form-error': timeoutSecs() === undefined }}>
          {timeoutSecs() === undefined ? 'Enter a whole number of seconds, or leave empty.' : 'A command still running after this limit is stopped, and the run stops with it (like exit code 128).'}
        </p>
      </div>
    </ModalFrame>
  );
}
