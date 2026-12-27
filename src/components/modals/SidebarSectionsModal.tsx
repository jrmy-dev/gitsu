import { For } from 'solid-js';
import { ModalFrame } from './ModalFrame';
import { closeModal } from '../../stores/appStore';
import { hiddenSections, toggleSectionVisibility } from '../../stores/repoStore';
import { SIDEBAR_SECTION_KEYS, SIDEBAR_SECTION_LABELS } from '../../utils/sidebarSections';

export function SidebarSectionsModal() {
  return (
    <ModalFrame
      title="Sidebar sections"
      width={380}
      footer={<button class="btn-secondary" onClick={closeModal}>Done</button>}
    >
      <div class="modal-form sidebar-sections" role="group" aria-label="Sidebar sections">
        <For each={SIDEBAR_SECTION_KEYS}>
          {(key) => (
            <label class="form-checkbox">
              <input type="checkbox" checked={!hiddenSections().includes(key)} onChange={() => toggleSectionVisibility(key)} />
              {SIDEBAR_SECTION_LABELS[key]}
            </label>
          )}
        </For>
        <p class="modal-hint">Turn off a section to hide it. LFS is listed only when Git LFS is installed or the repository uses it.</p>
      </div>
    </ModalFrame>
  );
}
