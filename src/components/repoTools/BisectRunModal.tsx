import { createSignal, createUniqueId } from 'solid-js';
import { ModalFrame } from '../modals/ModalFrame';
import { closeModal } from '../../stores/appStore';
import { bisectRun, parseTimeoutSecs, runBisectCommand } from '../../repoTools/bisectRun';

export function BisectRunModal(props: { repoId: string }) {
  // Pairs each visible label with its field, so the field is named by it (not by its placeholder).
  const fid = createUniqueId();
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
      subtitle="Tests each commit with a command (git bisect run)"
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
        <label class="form-label" for={`${fid}-cmd`}>Command or script testing the checked-out commit</label>
        <input id={`${fid}-cmd`} class="form-input mono" autofocus placeholder="npm test" value={command()} onInput={e => setCommand(e.currentTarget.value)} />
        <p class="settings-hint">
          Runs in the working tree on each commit the bisect checks out (cmd on Windows, sh elsewhere and in WSL). The command must not leave tracked files modified.
        </p>
        <ul class="settings-hint bisect-codes">
          <li><code>0</code> marks the commit good</li>
          <li><code>125</code> skips it</li>
          <li>Other codes from <code>1</code> to <code>127</code> mark it bad</li>
          <li><code>128</code> and above stop the run</li>
        </ul>
        <label class="form-label" for={`${fid}-timeout`}>Time limit per commit, in seconds (optional)</label>
        <input id={`${fid}-timeout`} class="form-input mono" inputMode="numeric" placeholder="No limit" value={timeout()} onInput={e => setTimeoutSecs(e.currentTarget.value)} />
        <p class="settings-hint" classList={{ 'form-error': timeoutSecs() === undefined }}>
          {timeoutSecs() === undefined ? 'Enter a whole number of seconds, or leave empty.' : 'A command still running after this limit is stopped, and the run stops with it (like exit code 128).'}
        </p>
      </div>
    </ModalFrame>
  );
}
