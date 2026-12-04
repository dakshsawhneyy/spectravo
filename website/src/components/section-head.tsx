export function SectionHead({ eyebrow, title, lead, center = false }: { eyebrow: string; title: React.ReactNode; lead?: React.ReactNode; center?: boolean }) {
  return (
    <header className={center ? "mx-auto max-w-2xl text-center" : lead ? "grid gap-5 md:grid-cols-[1.3fr_1fr] md:items-end md:gap-12" : ""}>
      <div>
        <p className="eyebrow">{eyebrow}</p>
        <h2 className="h2 mt-4">{title}</h2>
      </div>
      {lead ? <p className={`lead ${center ? "mt-5" : "md:pb-1"}`}>{lead}</p> : null}
    </header>
  );
}
