export default function MiniRebase() {
  return (
    <div className="mini-rebase" style={{ width: "100%" }}>
      <div className="item">
        <span className="grip">≡</span>
        <span className="action pick">pick</span>
        <span style={{ fontFamily: "var(--font-mono)", color: "var(--fg-3)", fontSize: 9 }}>8a4f3c1</span>
        <span style={{ flex: 1 }}>diff: virtualize</span>
      </div>
      <div className="item dragging">
        <span className="grip">≡</span>
        <span className="action squash">squash</span>
        <span style={{ fontFamily: "var(--font-mono)", color: "var(--fg-3)", fontSize: 9 }}>bc91e02</span>
        <span style={{ flex: 1 }}>diff: tokenizer</span>
      </div>
      <div className="item">
        <span className="grip">≡</span>
        <span className="action reword">reword</span>
        <span style={{ fontFamily: "var(--font-mono)", color: "var(--fg-3)", fontSize: 9 }}>f5d8b40</span>
        <span style={{ flex: 1 }}>deps: solid 1.9.5</span>
      </div>
      <div className="item">
        <span className="grip">≡</span>
        <span className="action drop">drop</span>
        <span style={{ fontFamily: "var(--font-mono)", color: "var(--fg-3)", fontSize: 9 }}>2d710a8</span>
        <span style={{ flex: 1 }}>wip: experiment</span>
      </div>
    </div>
  );
}
