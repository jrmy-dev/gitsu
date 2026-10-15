import { Match, Show, Switch } from 'solid-js';
import {
  availableUpdate, installError, installPhase, installProgress, installUpdate, remindLater, restartApp, skipUpdate,
} from '../stores/updateStore';
import { openExternal } from '../utils/external';
import { toastError } from '../utils/errorHandler';

/** A thin bar above the status bar when a newer Gitsu is available. */
export function UpdateBanner() {
  return (
    <Show when={availableUpdate()}>
      {(u) => (
        <div class="update-banner" role="status">
          <span class="update-banner-text">
            <Switch>
              <Match when={installPhase() === 'downloading'}><strong>Downloading Gitsu v{u().version}</strong></Match>
              <Match when={installPhase() === 'ready'}><strong>Gitsu v{u().version}</strong> is installed. Restart to finish updating.</Match>
              <Match when={installPhase() === 'error'}>
                <strong class="update-banner-error">Update to v{u().version} failed</strong>
                <Show when={installError()}><span class="lc-dim" title={installError() ?? ''}> {installError()}</span></Show>
              </Match>
              <Match when={true}><strong>Gitsu v{u().version}</strong> is available <span class="lc-dim">(you have v{u().current})</span></Match>
            </Switch>
          </span>
          <div class="update-banner-actions">
            <Switch>
              <Match when={installPhase() === 'downloading'}>
                <span class="update-banner-progress" role="progressbar" aria-label="Download progress" aria-valuemin={0} aria-valuemax={100}
                  aria-valuenow={installProgress() === null ? undefined : Math.round(installProgress()! * 100)}>
                  <span style={{ width: `${Math.round((installProgress() ?? 0.05) * 100)}%` }} />
                </span>
                <span class="lc-dim update-banner-pct">{installProgress() === null ? '…' : `${Math.round(installProgress()! * 100)}%`}</span>
              </Match>
              <Match when={installPhase() === 'ready'}>
                <button class="btn-primary rm-btn" onClick={() => restartApp().catch(e => toastError(e, 'Could not restart'))}>Restart now</button>
              </Match>
              <Match when={true}>
                <button class="btn-secondary rm-btn" title="Open the release page" onClick={() => void openExternal(u().url)}>Release notes</button>
                <Show when={u().can_install}>
                  <button class="btn-primary rm-btn" onClick={() => void installUpdate()}>
                    {installPhase() === 'error' ? 'Retry' : 'Install'}
                  </button>
                </Show>
                <button class="btn-secondary rm-btn" title="Remind me later" onClick={() => void remindLater()}>Later</button>
                <button class="btn-secondary rm-btn" title="Skip this version" onClick={() => void skipUpdate()}>Skip</button>
              </Match>
            </Switch>
          </div>
        </div>
      )}
    </Show>
  );
}
