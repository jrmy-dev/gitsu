// Settings › Tools: external editor, terminal, diff tool and merge tool. Detected tools are
// listed by name; "Custom command" takes a template run without a shell.
import { createSignal, For, onMount, Show } from 'solid-js';
import type { JSX } from 'solid-js';
import { appSettings, updateAppSettings, type AppSettings } from '../stores/appStore';
import { shortcutHint } from '../shortcuts';
import { detectTools, detectedTools, type ToolInfo } from '../externalTools';

type ToolKey = 'external_editor' | 'external_terminal' | 'diff_tool' | 'merge_tool';
type CommandKey = 'external_editor_command' | 'external_terminal_command' | 'diff_tool_command' | 'merge_tool_command';

interface Option { value: string; label: string }

function ToolRow(props: {
  id: string;
  label: string;
  setting: ToolKey;
  command: CommandKey;
  none: string;
  options: Option[];
  placeholders: string;
  example: string;
  /** One line under the select: the label stays the setting's name. */
  hint?: JSX.Element;
}): JSX.Element {
  const value = () => (appSettings()[props.setting] as string) ?? '';
  // A tool saved earlier but not found now stays listed, so the choice is not silently lost.
  const options = () => {
    const v = value();
    const list = props.options;
    return v && v !== 'custom' && !list.some(o => o.value === v) ? [...list, { value: v, label: `${v} (not found)` }] : list;
  };
  return (
    <>
      <label class="form-label" for={props.id}>{props.label}</label>
      <select id={props.id} class="form-input w-md" value={value()} aria-describedby={props.hint ? `${props.id}-hint` : undefined}
        onChange={e => void updateAppSettings({ [props.setting]: e.currentTarget.value } as Partial<AppSettings>)}>
        <option value="">{props.none}</option>
        <For each={options()}>{(o) => <option value={o.value}>{o.label}</option>}</For>
        <option value="custom">Custom command</option>
      </select>
      <Show when={props.hint}><p class="settings-hint" id={`${props.id}-hint`}>{props.hint}</p></Show>
      <Show when={value() === 'custom'}>
        <input
          class="form-input mono w-lg"
          placeholder={props.example}
          aria-label={`${props.label} command`}
          value={appSettings()[props.command] as string}
          onInput={e => void updateAppSettings({ [props.command]: e.currentTarget.value } as Partial<AppSettings>)}
        />
        <p class="settings-hint">Placeholders: {props.placeholders}. Quote arguments with spaces ("…" or '…'); the command runs without a shell.</p>
      </Show>
    </>
  );
}

const toOptions = (tools: ToolInfo[] | undefined): Option[] => (tools ?? []).map(t => ({ value: t.id, label: t.name }));

export function ToolsSettings(): JSX.Element {
  const [busy, setBusy] = createSignal(false);
  onMount(() => { void detectTools(); });
  const rescan = async () => {
    setBusy(true);
    try { await detectTools(true); } finally { setBusy(false); }
  };
  const gitOption = (name: string | null | undefined, key: string): Option[] =>
    [{ value: 'git-config', label: name ? `Use Git config (${key} = ${name})` : `Use Git config (${key} not set)` }];

  // The hint shows the binding in effect (the user may have rebound or removed it).
  const diffKey = () => shortcutHint('externalDiff');

  return (
    <div class="settings-section modal-form">
      {/* Rescan sits on the line it refreshes, as on the Agents tab, at the 28px heading-row height. */}
      <div class="lc-row">
        <p class="settings-hint lc-grow">Each list shows the tools found on this computer; choose Custom command for any other.</p>
        <button class="btn-secondary rm-btn" disabled={busy()} onClick={() => void rescan()}>{busy() ? 'Scanning…' : 'Rescan'}</button>
      </div>

      <ToolRow id="settings-editor" label="External editor" setting="external_editor" command="external_editor_command"
        none="None" options={toOptions(detectedTools()?.editors)}
        placeholders="$REPO (repository), $FILE (file, or the repository), $LINE" example={'myeditor --line $LINE "$FILE"'} />

      <ToolRow id="settings-terminal" label="External terminal" setting="external_terminal" command="external_terminal_command"
        none="First one found" options={toOptions(detectedTools()?.terminals)}
        placeholders="$REPO (the folder to open)" example={'myterm --cwd "$REPO"'} />

      <ToolRow id="settings-diff-tool" label="Diff tool" setting="diff_tool" command="diff_tool_command"
        hint={diffKey() ? <>Shortcut: <kbd class="shortcut-kbd">{diffKey()}</kbd></> : undefined}
        none="None" options={[...gitOption(detectedTools()?.git_diff_tool, 'diff.tool'), ...toOptions(detectedTools()?.diff_tools)]}
        placeholders="$LOCAL (before), $REMOTE (after), $MERGED / $FILE (working file)" example={'mydiff "$LOCAL" "$REMOTE"'} />

      <ToolRow id="settings-merge-tool" label="Merge tool" setting="merge_tool" command="merge_tool_command"
        none="None" options={[...gitOption(detectedTools()?.git_merge_tool, 'merge.tool'), ...toOptions(detectedTools()?.diff_tools)]}
        placeholders="$BASE, $LOCAL (ours), $REMOTE (theirs), $MERGED (the file to write)" example={'mymerge "$BASE" "$LOCAL" "$REMOTE" -o "$MERGED"'} />
      <p class="settings-hint">Named diff and merge tools run through Git (<code>git difftool</code> / <code>git mergetool --tool=…</code>); Git's merge tool stages the file when the tool reports success.</p>
      <label class="form-checkbox">
        <input
          type="checkbox"
          checked={appSettings().delete_orig_after_merge}
          onChange={e => void updateAppSettings({ delete_orig_after_merge: e.currentTarget.checked })}
        />
        {/* One span: the label is a flex row, and bare text around <code> would split into columns. */}
        <span>Delete <code>.orig</code> backup files after merging</span>
      </label>
      <p class="settings-hint">Merge tools leave <code>file.orig</code> next to a file they resolved. It is removed once the conflict is resolved, unless Git tracks a file with that name.</p>
    </div>
  );
}
