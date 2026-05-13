function ProviderCard({ nm, model }: { nm: string; model: string }) {
  return (
    <div className="provider">
      <div className="name">{nm}</div>
      <div className="model">{model}</div>
    </div>
  );
}

export default function Providers() {
  return (
    <div className="providers">
      <div className="providers-label">4 providers · 0 lock-in</div>
      <div className="providers-grid">
        <ProviderCard nm="Anthropic"   model="Claude Sonnet · Haiku"/>
        <ProviderCard nm="OpenAI"      model="GPT-4o · 4o-mini"/>
        <ProviderCard nm="OpenRouter"  model="300+ modèles · BYO"/>
        <ProviderCard nm="Ollama"      model="Local · llama3 · mistral"/>
      </div>
    </div>
  );
}
