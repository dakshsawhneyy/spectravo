export function SectionHead({ eyebrow, title, lead, align = "center" }: { eyebrow?: string; title: React.ReactNode; lead?: React.ReactNode; align?: "center" | "left" }) {
  return (
    <header className={align === "center" ? "mx-auto max-w-[44rem] text-center" : "max-w-[40rem]"}>
      {eyebrow ? <p className="eyebrow">{eyebrow}</p> : null}
      <h2 className={`h2 ${eyebrow ? "mt-4" : ""}`}>{title}</h2>
      {lead ? <p className={`lead mt-5 ${align === "center" ? "mx-auto max-w-[36rem]" : ""}`}>{lead}</p> : null}
    </header>
  );
}
