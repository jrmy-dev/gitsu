import { Show } from 'solid-js';

interface CommitDetailsPanelProps {
  sha: string | null;
  message: string;
  author: string;
  date: number;
  parents: string[];
  isSelected: boolean;
}

export function CommitDetailsPanel(props: CommitDetailsPanelProps) {
  return (
    <Show when={props.sha}>
      <div style={{
        padding: '10px 12px',
        'border-radius': '6px',
        border: '1px solid',
        transition: 'all 0.15s ease',
        background: props.isSelected ? '#0f172a' : '#111827',
        'border-color': props.isSelected ? '#3b82f6' : '#1f2937',
        'box-shadow': props.isSelected ? '0 0 0 1px #1d4ed8' : 'none',
      }}>
        <div style={{ display: 'flex', 'align-items': 'center', gap: '8px', 'margin-bottom': '6px' }}>
          <code style={{ 'font-size': '11px', color: '#60a5fa', 'font-family': 'var(--font-mono)' }}>
            {props.sha!.slice(0, 12)}
          </code>
          <Show when={props.isSelected}>
            <span style={{ 'font-size': '10px', background: '#1e3a5f', color: '#93c5fd', padding: '1px 6px', 'border-radius': '3px' }}>selected</span>
          </Show>
        </div>
        <p style={{ 'font-size': '12px', color: '#f1f5f9', 'font-weight': '500', margin: '0 0 4px 0', 'word-break': 'break-word' }}>
          {props.message}
        </p>
        <p style={{ 'font-size': '11px', color: '#6b7280', margin: '0 0 2px 0' }}>{props.author}</p>
        <p style={{ 'font-size': '10px', color: '#4b5563', margin: '0' }}>
          {new Date(props.date * 1000).toLocaleString()}
        </p>
        <Show when={props.parents.length > 1}>
          <p style={{ 'font-size': '10px', color: '#7c3aed', margin: '4px 0 0 0' }}>
            Merge commit · {props.parents.length} parents
          </p>
        </Show>
      </div>
    </Show>
  );
}
