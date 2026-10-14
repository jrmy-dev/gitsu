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
            <strong>Gitsu v{u().version}</strong> is available <span class="lc-dim">(you have v{u().current})</span>
          </span>
          <Switch>
            <Match when={installPhase() === 'downloading'}>
              <span class="update-banner-progress" aria-label="Download progress">
                <span style={{ width: `${Math.round((installProgress() ?? 0.05) * 100)}%` }} />
              </span>
              <span class="lc-dim">{installProgress() === null ? 'Downloading…' : `${Math.round(installProgress()! * 100)}%`}</span>
            </Match>
            <Match when={installPhase() === 'ready'}>
              <span class="lc-dim">Installed.</span>
              <button class="btn-primary rm-btn" onClick={() => restartApp().catch(e => toastError(e, 'Could not restart'))}>Restart now</button>
            </Match>
            <Match when={true}>
              <Show when={installPhase() === 'error'}>
                <span class="update-banner-error" title={installError() ?? ''}>Update failed</span>
              </Show>
              <button class="btn-secondary rm-btn" onClick={() => void openExternal(u().url)}>View release</button>
              <Show when={u().can_install}>
                <button class="btn-primary rm-btn" onClick={() => void installUpdate()}>Download and install</button>
              </Show>
              <button class="btn-secondary rm-btn" onClick={() => void remindLater()}>Remind me later</button>
              <button class="btn-secondary rm-btn" onClick={() => void skipUpdate()}>Skip this version</button>
            </Match>
          </Switch>
        </div>
      )}
    </Show>
  );
}
