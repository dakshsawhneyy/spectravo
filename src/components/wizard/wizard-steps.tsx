import { existsSync } from "node:fs";
import path from "node:path";
import type { ReactNode } from "react";
import type { WizardDef } from "@/wizard/types";
import { ISSUES_URL, WIZARD_FOOTER_AFTER, WIZARD_FOOTER_BEFORE, WIZARD_FOOTER_LINK, provenance, wizardHeader, xChecklist, CHECKLIST_LAST_LINE, type CheckItem } from "@/wizard/wizard-model";
import { CopyValue } from "./copy-value";

/** The wizard, generic and data-driven (design 8a): numbered steps, the open one first, each with its clicks, a screenshot slot, "if you see" lines and where its wording comes from. */
export function WizardSteps({
  def,
  name,
  callback,
  openStep,
  slots = {},
}: {
  def: WizardDef;
  name: string;
  /** The exact callback address to copy at the step that has `copy: "callback"`, or null when it cannot be computed (the page says why elsewhere). */
  callback: string | null;
  openStep: number;
  /** The page's own forms (keys, Connect button, checklist), put into the steps that ask for them. */
  slots?: { paste?: ReactNode; connect?: ReactNode; checklist?: ReactNode };
}) {
  return (
    <section className="card pad stack-gap" aria-labelledby="wizH">
      <h2 className="sec" id="wizH">{wizardHeader(def, name)}</h2>
      <ol className="stack-gap">
        {def.steps.map((s) => (
          <li key={s.n}>
            <details open={s.n === openStep}>
              <summary><strong>Step {s.n}.</strong> {s.title}</summary>
              <p className="sec-sub">{s.goal}</p>
              <ul className="note-line">
                {s.clicks.map((c) => (
                  <li key={c}>{c}</li>
                ))}
              </ul>
              {s.copy === "callback" ? (callback ? <CopyValue value={callback} label={`The address ${name} must send you back to`} /> : <p className="alert bad" role="alert">The callback address cannot be worked out yet (see the notice at the top of this page).</p>) : null}
              {s.paste ? slots.paste : null}
              {s.connect ? slots.connect : null}
              {s.checklist ? slots.checklist : null}
              {s.ifYouSee.length ? (
                <ul className="note-line">
                  {s.ifYouSee.map((t) => (
                    <li key={t}>If you see {t}</li>
                  ))}
                </ul>
              ) : null}
              {s.image ? <ImageSlot slot={s.image} alt={s.imageAlt} /> : null}
              <p className="note-line">{provenance(s, name)}</p>
            </details>
          </li>
        ))}
      </ol>
      <p className="note-line">{WIZARD_FOOTER_BEFORE}<a href={ISSUES_URL} rel="noreferrer">{WIZARD_FOOTER_LINK}</a>{WIZARD_FOOTER_AFTER}</p>
    </section>
  );
}

/** The screenshot if its file exists, else a grey box with the alt text (design 8a: "text-only steps must work without the images"). */
function ImageSlot({ slot, alt }: { slot: string; alt: string }) {
  const file = path.join(process.cwd(), "public", "wizard", `${slot}.png`);
  if (existsSync(file)) {
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={`/wizard/${slot}.png`} alt={alt} width={640} />;
  }
  return <p className="note-line" role="img" aria-label={alt} style={{ background: "#eee", padding: "1rem", borderRadius: 6 }}>[screenshot not added yet: {alt}]</p>;
}

/** The checklist of step 11 (X). Items are computed by xChecklist; "unknown" is shown as such, never as a pass. */
export function ChecklistView({ items }: { items: CheckItem[] }) {
  const mark = { ok: "✓", bad: "✗", unknown: "?" } as const;
  return (
    <div className="stack-gap">
      <ul className="note-line">
        {items.map((i) => (
          <li key={i.key}>{mark[i.state]} {i.text}{i.fixStep ? ` (step ${i.fixStep})` : ""}</li>
        ))}
      </ul>
      <p className="note-line">{CHECKLIST_LAST_LINE}</p>
    </div>
  );
}

export { xChecklist };
