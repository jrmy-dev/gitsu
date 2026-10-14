import { appSettings } from '../stores/appStore';
import { confirm, type ConfirmOptions } from '../components/ConfirmDialog';

/** Asks before a destructive action unless Settings › "Confirm destructive operations" is off. */
export function confirmDestructive(opts: ConfirmOptions): Promise<boolean> {
  if (!appSettings().confirm_destructive_ops) return Promise.resolve(true);
  return confirm({ dangerConfirm: true, ...opts });
}
