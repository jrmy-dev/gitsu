import { createSignal, Match, Show, Switch } from 'solid-js';
import {
  availableUpdate, installError, installPhase, installProgress, installUpdate, remindLater, restartApp, skipUpdate,
} from '../stores/updateStore';
import { openExternal } from '../utils/external';
import { toastError } from '../utils/errorHandler';

/** The updater's reasons are lower-case fragments ("signature verification failed: …"): shown as a sentence on their own line. */
const sentence = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** "Later" on the installed banner: hidden until the next start, which applies the update anyway. */
const [installedDismissed, setInstalledDismissed] = createSignal(false);

/** A thin bar above the status bar when a newer Gitsu is available. */
export function UpdateBanner() {
  return (
    <Show when={installPhase() === 'ready' && installedDismissed() ? null : availableUpdate()}>
      {(u) => (
        <div class="update-banner" role="status">
          <span class="update-banner-text" classList={{ 'with-detail': installPhase() === 'error' && !!installError() }}>
            <Switch>
              <Match when={installPhase() === 'downloading'}><strong>Downloading Gitsu {u().version}</strong></Match>
              <Match when={installPhase() === 'ready'}><strong>Gitsu {u().version}</strong> is installed. Restart to finish updating.</Match>
              <Match when={installPhase() === 'error'}>
                <strong class="update-banner-error">Update to {u().version} failed</strong>
                {/* The reason gets its own line so it never reads as part of the title. */}
                <Show when={installError()}>{(err) => <span class="update-banner-detail" title={err()}>{sentence(err())}</span>}</Show>
              </Match>
              <Match when={true}><strong>Gitsu {u().version}</strong> is available <span class="lc-dim">(you have {u().current})</span></Match>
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
              {/* The banner's one action has the same emphasis in every state: Install, Retry and Restart now. */}
              <Match when={installPhase() === 'ready'}>
                <button class="btn-secondary rm-btn" onClick={() => restartApp().catch(e => toastError(e, 'Could not restart'))}>Restart now</button>
                <button class="update-banner-quiet" title="The update is applied the next time Gitsu starts" onClick={() => setInstalledDismissed(true)}>Later</button>
              </Match>
              <Match when={true}>
                <button class="update-banner-quiet" title="Open the release page" onClick={() => void openExternal(u().url)}>Release notes</button>
                <Show when={u().can_install}>
                  <button class="btn-secondary rm-btn" onClick={() => void installUpdate()}>
                    {installPhase() === 'error' ? 'Retry' : 'Install'}
                  </button>
                </Show>
                <button class="update-banner-quiet" title="Remind me later" onClick={() => void remindLater()}>Later</button>
                <button class="update-banner-quiet" onClick={() => void skipUpdate()}>Skip this version</button>
              </Match>
            </Switch>
          </div>
        </div>
      )}
    </Show>
  );
}
