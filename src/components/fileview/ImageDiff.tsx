// Old / new image of a changed file, side by side or overlaid with an opacity slider.
import { createEffect, createSignal, Show } from 'solid-js';
import type { JSX } from 'solid-js';
import { invoke } from '@tauri-apps/api/core';
import type { FileBytesDTO } from '../../types';
import { errorMessage } from '../../utils/errorHandler';
import { formatBytes, imageMime } from '../../utils/textFile';
import type { SideRef } from './shared';

interface Loaded { url: string | null; size: number; note: string | null }

const [mode, setMode] = createSignal<'side' | 'overlay'>('side');

async function load(repoId: string, side: SideRef | null): Promise<Loaded | null> {
  if (!side) return null;
  try {
    const b = await invoke<FileBytesDTO>('cmd_read_file_bytes', { repoId, rev: side.rev, path: side.path });
    if (!b.base64) return { url: null, size: b.size, note: `Too large to preview (${formatBytes(b.size)})` };
    return { url: `data:${imageMime(side.path) ?? 'application/octet-stream'};base64,${b.base64}`, size: b.size, note: null };
  } catch (e) {
    return { url: null, size: 0, note: errorMessage(e, 'Could not read the image') };
  }
}

export function ImageDiff(props: { repoId: string; old: SideRef | null; new: SideRef | null }): JSX.Element {
  const [images, setImages] = createSignal<{ old: Loaded | null; new: Loaded | null } | null>(null);
  const [opacity, setOpacity] = createSignal(50);
  let req = 0;
  createEffect(() => {
    const { repoId } = props;
    const o = props.old; const n = props.new;
    const id = ++req;
    setImages(null);
    void Promise.all([load(repoId, o), load(repoId, n)]).then(([a, b]) => { if (id === req) setImages({ old: a, new: b }); });
  });

  const both = () => !!images()?.old?.url && !!images()?.new?.url;

  return (
    <div class="img-diff">
      <div class="img-diff-bar">
        <div class="diff-seg" role="group" aria-label="Image comparison">
          <button class="diff-seg-btn" classList={{ active: mode() === 'side' }} aria-pressed={mode() === 'side'} onClick={() => setMode('side')}>Side by side</button>
          <button class="diff-seg-btn" classList={{ active: mode() === 'overlay' }} aria-pressed={mode() === 'overlay'} disabled={!both()} onClick={() => setMode('overlay')}>Overlay</button>
        </div>
        <Show when={mode() === 'overlay' && both()}>
          <label class="img-diff-slider">
            Old
            <input type="range" min="0" max="100" value={opacity()} onInput={e => setOpacity(Number(e.currentTarget.value))} aria-label="New image opacity" />
            New
          </label>
        </Show>
      </div>
      <Show when={images()} fallback={<div class="dv-empty">Loading images…</div>}>
        {(imgs) => (
          <Show
            when={mode() === 'overlay' && both()}
            fallback={
              <div class="img-diff-sides">
                <ImagePane label="Before" img={imgs().old} missing="Not present before" kind="del" />
                <ImagePane label="After" img={imgs().new} missing="Deleted" kind="add" />
              </div>
            }
          >
            <div class="img-diff-overlay">
              <img src={imgs().old!.url!} alt="Before" />
              <img src={imgs().new!.url!} alt="After" style={{ opacity: opacity() / 100 }} />
            </div>
          </Show>
        )}
      </Show>
    </div>
  );
}

function ImagePane(props: { label: string; img: Loaded | null; missing: string; kind: 'add' | 'del' }): JSX.Element {
  const [dims, setDims] = createSignal<string | null>(null);
  return (
    <figure class={`img-diff-pane ${props.kind}`}>
      <figcaption>
        <span>{props.label}</span>
        <Show when={props.img?.url}>
          <span class="img-diff-meta">{dims() ?? '…'} · {formatBytes(props.img!.size)}</span>
        </Show>
      </figcaption>
      <Show when={props.img?.url} fallback={<div class="img-diff-missing">{props.img?.note ?? props.missing}</div>}>
        <div class="img-diff-frame">
          <img src={props.img!.url!} alt={props.label}
            onLoad={e => setDims(`${e.currentTarget.naturalWidth} × ${e.currentTarget.naturalHeight}`)} />
        </div>
      </Show>
    </figure>
  );
}
