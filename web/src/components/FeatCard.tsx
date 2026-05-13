import { type ReactNode } from "react";

interface FeatCardProps {
  icon: ReactNode;
  title: string;
  desc: string;
  visual?: ReactNode;
  klass?: string;
}

export default function FeatCard({ icon, title, desc, visual, klass }: FeatCardProps) {
  return (
    <div className={"feat-card " + (klass || "")}>
      <div className="ico-wrap">{icon}</div>
      <h3>{title}</h3>
      <p>{desc}</p>
      {visual && <div className="visual">{visual}</div>}
    </div>
  );
}
