export default function MiniConflict() {
  return (
    <div className="mini-conflict">
      <div className="pane ours">
        <div className="label">Ours</div>
        <div className="ln">let m = ours.clone();</div>
        <div className="ln">for (k, v) in ours {"{"}</div>
        <div className="ln">{"  m.insert(k, v);"}</div>
        <div className="ln">{"}"}</div>
      </div>
      <div className="pane base">
        <div className="label">Base</div>
        <div className="ln">let m = Tree::new();</div>
        <div className="ln">// fixme: 3-way</div>
        <div className="ln">m.insert(k, v);</div>
      </div>
      <div className="pane theirs">
        <div className="label">Theirs</div>
        <div className="ln">let m = Tree::new();</div>
        <div className="ln">for k in union(o,t) {"{"}</div>
        <div className="ln">{"  let r = merge(...);"}</div>
        <div className="ln">{"}"}</div>
      </div>
    </div>
  );
}
