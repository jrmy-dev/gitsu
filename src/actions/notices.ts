// One-time notices about changed default key bindings, shown after an upgrade.
import { formatShortcut } from '../keys';
import { showToast } from '../components/Toast';
import { isOverridden, type BindingOverrides } from './registry';

const PUSH_MOVED_KEY = 'gitsu_notice_push_moved';
/** Written by every version that had Ctrl+Shift+U = Push: its presence means an upgrade. */
const EXISTING_INSTALL_KEYS = ['gitsu_recent_repos', 'gitsu_sidebar_sections'];

type Store = Pick<Storage, 'getItem' | 'setItem'>;

/**
 * Whether to explain that Mod+Shift+U became "Unstage all" and Push moved to
 * Mod+Shift+K. Shown once, only to users upgrading from a version that had the old binding
 * and who did not rebind either action themselves. Marks the notice as seen.
 */
export function takePushMovedNotice(store: Store, overrides: BindingOverrides): boolean {
  try {
    if (store.getItem(PUSH_MOVED_KEY)) return false;
    store.setItem(PUSH_MOVED_KEY, '1');
    if (isOverridden('push', overrides) || isOverridden('unstageAll', overrides)) return false;
    return EXISTING_INSTALL_KEYS.some(k => store.getItem(k) !== null);
  } catch {
    return false;
  }
}

export function showUpgradeNotices(overrides: BindingOverrides): void {
  if (typeof localStorage === 'undefined' || !takePushMovedNotice(localStorage, overrides)) return;
  showToast(
    `${formatShortcut('Mod+Shift+U')} now unstages all changes`,
    'info',
    `Push moved to ${formatShortcut('Mod+Shift+K')}. Rebind it in Settings › Shortcuts.`,
    undefined,
    12_000,
  );
}
