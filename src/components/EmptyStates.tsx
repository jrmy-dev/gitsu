export function NoCommits() {
  return (
    <div style={{
      flex: '1', display: 'flex', 'flex-direction': 'column',
      'align-items': 'center', 'justify-content': 'center',
      color: 'var(--fg-4)', gap: '8px', padding: '32px',
    }}>
      <span style={{ 'font-size': '36px' }}>📭</span>
      <span style={{ 'font-size': '14px', 'font-weight': '600', color: 'var(--fg-3)' }}>No commits yet</span>
      <span style={{ 'font-size': '12px', 'text-align': 'center' }}>Make a change and create your first commit.</span>
    </div>
  );
}

export function NoChanges() {
  return (
    <div style={{
      display: 'flex', 'align-items': 'center', 'justify-content': 'center',
      height: '64px', color: 'var(--fg-4)', 'font-size': '12px', gap: '6px',
    }}>
      <span>✅</span>
      <span>Working tree clean</span>
    </div>
  );
}

export function SearchNoResults() {
  return (
    <div style={{
      display: 'flex', 'align-items': 'center', 'justify-content': 'center',
      height: '64px', color: 'var(--fg-4)', 'font-size': '12px',
    }}>
      No commits match your search
    </div>
  );
}
