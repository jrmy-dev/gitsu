import { createSignal, createUniqueId, Match, onCleanup, onMount, Show, Switch, For } from 'solid-js';
import { Portal } from 'solid-js/web';
import { currentRequest, respond, type CredentialAnswer, type CredentialRequest } from '../stores/credentialPrompts';
import { setupDialogFocus } from '../utils/a11y';
import { showToast } from './Toast';
import { trustLabel } from '../utils/dialogCopy';
import { WarningIcon } from './ConfirmDialog';
import { Icon } from '../icons';

/**
 * Credential / trust dialogs requested by a running network operation. Rendered in a portal
 * above every modal and confirm dialog, one request at a time.
 */
export function CredentialPromptHost() {
  return (
    <Show when={currentRequest()} keyed>
      {(req) => <Portal><PromptCard req={req} /></Portal>}
    </Show>
  );
}

function CopyButton(props: { text: string; label: string }) {
  const [copied, setCopied] = createSignal(false);
  let timer: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(timer));
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(props.text);
      showToast(`${props.label} copied`, 'success');
      setCopied(true);
      clearTimeout(timer);
      timer = setTimeout(() => setCopied(false), 1200);
    } catch {
      showToast(`Could not copy the ${props.label.toLowerCase()}`, 'error');
    }
  };
  return (
    <button type="button" class="icon-btn-sm cred-copy" onClick={copy} title="Copy" aria-label={`Copy ${props.label.toLowerCase()}`}>
      {copied() ? Icon.check(14) : Icon.copy(14)}
    </button>
  );
}

// Colon-separated byte fingerprints break only between pairs of bytes, so no line starts with ":".
const BYTE_FINGERPRINT = /^[0-9a-f]{2}(?::[0-9a-f]{2})+$/i;
function byteGroups(value: string): string[] | null {
  if (!BYTE_FINGERPRINT.test(value)) return null;
  return value.match(/[0-9a-f]{2}(?::[0-9a-f]{2})?:?/gi);
}

function Fingerprint(props: { label: string; value: string }) {
  return (
    <div class="cred-field">
      <div class="cred-field-label">{props.label}</div>
      <div class="cred-mono-row">
        <code class="cred-mono">
          <Show when={byteGroups(props.value)} fallback={props.value}>
            {(groups) => <For each={groups()}>{(g) => <>{g}<wbr /></>}</For>}
          </Show>
        </code>
        <CopyButton text={props.value} label={props.label} />
      </div>
    </div>
  );
}

function SecretInput(props: { id: string; label: string; value: string; onInput: (v: string) => void; ref: (el: HTMLInputElement) => void }) {
  const [shown, setShown] = createSignal(false);
  return (
    <>
      <label class="form-label" for={props.id}>{props.label}</label>
      <div class="cred-secret">
        <input
          id={props.id}
          ref={props.ref}
          class="form-input"
          type={shown() ? 'text' : 'password'}
          autocomplete="off"
          spellcheck={false}
          value={props.value}
          onInput={(e) => props.onInput(e.currentTarget.value)}
        />
        {/* A toggle keeps one name; the pressed state and the crossed eye say whether the value is visible. */}
        <button
          type="button" class="btn-secondary cred-toggle" aria-pressed={shown()} aria-label={`Show ${props.label.toLowerCase()}`}
          title={shown() ? 'Hide' : 'Show'} onClick={() => setShown(v => !v)}
        >
          {shown() ? Icon.eyeOff(14) : Icon.eye(14)}
        </button>
      </div>
    </>
  );
}

const isForm = (req: CredentialRequest) => req.kind === 'credentials' || req.kind === 'passphrase';

function PromptCard(props: { req: CredentialRequest }) {
  const req = props.req;
  const ids = { title: createUniqueId(), message: createUniqueId(), why: createUniqueId(), user: createUniqueId(), secret: createUniqueId() };
  const [username, setUsername] = createSignal(req.kind === 'credentials' ? req.username : '');
  const [secret, setSecret] = createSignal('');
  const [remember, setRemember] = createSignal(false);
  let card: HTMLDivElement | undefined;
  let userInput: HTMLInputElement | undefined;
  let secretInput: HTMLInputElement | undefined;

  const cancel = () => void respond(req, null);
  // Same rule as the other form dialogs: the primary stays disabled, and says why, until the required fields are filled.
  const missing = (): string | null => {
    if (req.kind === 'credentials') return !username().trim() ? 'Enter a username' : !secret() ? 'Enter a password or token' : null;
    if (req.kind === 'passphrase') return !secret() ? 'Enter the passphrase' : null;
    return null;
  };
  const submit = () => {
    if (missing()) return;
    let answer: CredentialAnswer = {};
    if (req.kind === 'credentials') answer = { username: username().trim(), secret: secret(), remember: remember() };
    else if (req.kind === 'passphrase') answer = { secret: secret() };
    setSecret('');
    void respond(req, answer);
  };

  onMount(() => {
    if (!card) return;
    // Trust decisions start on Cancel so a reflexive Enter never trusts a server.
    onCleanup(setupDialogFocus(card, () => {
      if (req.kind === 'credentials') return req.username ? secretInput : userInput;
      if (req.kind === 'passphrase') return secretInput;
      return card?.querySelector<HTMLElement>('.cred-cancel');
    }));
    // Capture phase + stopPropagation: Escape / Enter must not also reach a modal underneath.
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); cancel(); return; }
      if (e.key !== 'Enter' || e.isComposing) return;
      e.stopPropagation();
      const target = e.target as HTMLElement | null;
      if (target?.closest('.cred-dialog') && target.closest('button')) return;
      e.preventDefault();
      if (isForm(req) && target?.closest('.cred-dialog')) submit();
    };
    window.addEventListener('keydown', onKey, true);
    onCleanup(() => window.removeEventListener('keydown', onKey, true));
  });

  const title = () => {
    switch (req.kind) {
      case 'credentials': return `Sign in to ${req.host}`;
      case 'passphrase': return 'Unlock SSH key';
      case 'unknown_host_key': return 'Unknown SSH host';
      case 'changed_host_key': return 'SSH host key has changed';
      case 'certificate': return 'Untrusted certificate';
    }
  };

  return (
    <div class="confirm-backdrop cred-backdrop">
      <div
        ref={card}
        class="confirm-dialog cred-dialog gitsu-fadein"
        classList={{ 'cred-danger': req.kind === 'changed_host_key', 'cred-warn': req.kind === 'unknown_host_key' || req.kind === 'certificate' }}
        role={isForm(req) ? 'dialog' : 'alertdialog'}
        aria-modal="true"
        aria-labelledby={ids.title}
        aria-describedby={req.kind === 'changed_host_key' ? `${ids.message} ${ids.message}-more` : ids.message}
      >
        <div class="confirm-head">
          <Show when={req.kind === 'changed_host_key' || req.kind === 'unknown_host_key' || req.kind === 'certificate'}><WarningIcon /></Show>
          <h3 class="confirm-title" id={ids.title}>{title()}</h3>
        </div>
        <Switch>
          <Match when={req.kind === 'credentials' && req}>
            {(r) => (
              <form class="modal-form" onSubmit={(e) => { e.preventDefault(); submit(); }}>
                {/* A rejection is one load-error line: the icon carries the danger colour, the sentence stays ink. */}
                <Show
                  when={r().rejected}
                  fallback={<p class="confirm-message" id={ids.message}>Enter a username and password or access token for <span class="mono">{r().url}</span>.</p>}
                >
                  <p class="load-error cred-rejected" role="alert" id={ids.message}>
                    <span class="load-error-icon" aria-hidden="true">{Icon.warning(14)}</span>
                    <span class="load-error-text">The server rejected these credentials. Check them and try again.</span>
                  </p>
                </Show>
                <label class="form-label" for={ids.user}>Username</label>
                <input id={ids.user} ref={userInput} class="form-input" autocomplete="off" spellcheck={false} value={username()} onInput={(e) => setUsername(e.currentTarget.value)} />
                <SecretInput id={ids.secret} label="Password or token" value={secret()} onInput={setSecret} ref={(el) => { secretInput = el; }} />
                <Show when={r().can_remember}>
                  <label class="form-checkbox cred-remember">
                    <input type="checkbox" checked={remember()} onChange={(e) => setRemember(e.currentTarget.checked)} />
                    Remember in the Git credential helper
                  </label>
                </Show>
              </form>
            )}
          </Match>
          <Match when={req.kind === 'passphrase' && req}>
            {(r) => (
              <form class="modal-form" onSubmit={(e) => { e.preventDefault(); submit(); }}>
                <p class="confirm-message" id={ids.message}>
                  <Show when={r().rejected}><span class="cred-error">Wrong passphrase.</span> </Show>
                  Enter the passphrase of <span class="mono">{r().key_path}</span>. It is kept in memory until Gitsu quits.
                </p>
                <SecretInput id={ids.secret} label="Passphrase" value={secret()} onInput={setSecret} ref={(el) => { secretInput = el; }} />
              </form>
            )}
          </Match>
          <Match when={req.kind === 'unknown_host_key' && req}>
            {(r) => (
              <>
                <p class="confirm-message" id={ids.message}>
                  The authenticity of <span class="mono">{r().port === 22 ? r().host : `[${r().host}]:${r().port}`}</span> cannot be established.
                  Compare the fingerprint with the one published by the server's administrator before trusting it.
                  Trusting adds the host to your known_hosts file.
                </p>
                <Fingerprint label={`${r().key_type} fingerprint`} value={r().fingerprint} />
                <Show when={r().other_key_types.length}>
                  {/* Each key type stays whole: "ssh-" and "rsa" must not split across lines. */}
                  <p class="modal-hint">Keys of another type are already known for this host: <For each={r().other_key_types}>{(t, i) => <>{i() ? ', ' : ''}<code class="cred-keytype">{t}</code></>}</For>.</p>
                </Show>
              </>
            )}
          </Match>
          <Match when={req.kind === 'changed_host_key' && req}>
            {(r) => (
              <>
                {/* What happened leads; why and what to do follow as a quieter paragraph. */}
                <p class="confirm-message" id={ids.message}>
                  The server's key differs from the one you trusted. The connection was refused: someone may be intercepting it.
                </p>
                <p class="confirm-message-more" id={`${ids.message}-more`}>
                  The {r().key_type} key of <span class="mono">{r().host}</span> does not match <span class="mono">{r().known_hosts_path}</span>.
                  If the server's key really changed, remove the old entry, then try again:
                </p>
                <Fingerprint label="Command" value={r().fix_command} />
                <Fingerprint label="Known fingerprint" value={r().known_fingerprint} />
                <Fingerprint label="Received fingerprint" value={r().fingerprint} />
              </>
            )}
          </Match>
          <Match when={req.kind === 'certificate' && req}>
            {(r) => (
              <>
                <p class="confirm-message" id={ids.message}>
                  {/* The prompt opens for any failed verification: the causes are possibilities, never one stated as fact. */}
                  The TLS certificate of <span class="mono">{r().host}</span> could not be verified: it may be self-signed, expired, or issued
                  by a private authority. Only trust it if you expected this certificate.
                </p>
                <For each={[['Subject', r().subject], ['Issuer', r().issuer]] as const}>
                  {([label, value]) => (
                    <Show when={value}>
                      <div class="cred-field"><div class="cred-field-label">{label}</div><div class="cred-mono">{value}</div></div>
                    </Show>
                  )}
                </For>
                <Fingerprint label="SHA-256 fingerprint" value={r().fingerprint} />
              </>
            )}
          </Match>
        </Switch>
        <div class="confirm-actions">
          <Show
            when={req.kind !== 'changed_host_key'}
            fallback={<button class="btn-secondary cred-cancel" onClick={cancel}>Close</button>}
          >
            <Show when={missing()}><span class="modal-why" id={ids.why}>{missing()}</span></Show>
            <button class="btn-secondary cred-cancel" onClick={cancel}>Cancel</button>
            <button class="btn-primary cred-ok" disabled={!!missing()} aria-describedby={missing() ? ids.why : undefined} onClick={submit}>
              {req.kind === 'credentials' ? 'Sign in'
                : req.kind === 'passphrase' ? 'Unlock'
                : trustLabel(req.kind === 'certificate' ? 'certificate' : 'host')}
            </button>
          </Show>
        </div>
      </div>
    </div>
  );
}
