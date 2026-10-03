import { open as shellOpen } from '@tauri-apps/plugin-shell';
import { toastError } from './errorHandler';

/** Opens a URL in the system browser (window.open does nothing useful inside the Tauri webview). */
export async function openExternal(url: string): Promise<void> {
  try {
    await shellOpen(url);
  } catch (e) {
    toastError(e, 'Could not open browser');
  }
}
