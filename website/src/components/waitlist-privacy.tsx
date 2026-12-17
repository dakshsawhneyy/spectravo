import { PRIVACY_CONTACT } from "~/lib/site";

// Privacy notice for the hosted-version waitlist. DRAFT: wording from work/research/s144-waitlist-options.md section 3 (S-144),
// facts about Buttondown from the pages listed there (read 17 Dec 2026). Not legal advice; Daksh must approve it, choose the
// contact address and the retention rule before the form goes live. Remove the DRAFT label only when he has approved it.
const CONTACT = PRIVACY_CONTACT ?? "[contact address: Daksh to choose]";

/** The DRAFT marker. Always visible, never colour-only. */
function DraftBadge() {
  return <strong className="mr-2 rounded-md bg-warn-soft px-2 py-0.5 font-mono text-[11.5px] font-semibold uppercase tracking-wider text-warn">Draft</strong>;
}

/** The two sentences that sit directly under the button. */
export function PrivacyLine() {
  return (
    <p id="waitlist-privacy-line" className="mt-5 text-[14px] leading-relaxed text-muted">
      <DraftBadge />
      <span className="font-medium text-fg">Privacy notice, draft for Daksh&apos;s approval, not final.</span> We&apos;ll use your email (and your answer, if you give one)
      only to tell you if a hosted Spectravo launches and to decide whether to build it; we never sell or share it. It&apos;s stored by Buttondown, a newsletter
      service in the United States, and you can unsubscribe from any email or write to <span className="whitespace-nowrap font-medium text-fg">{CONTACT}</span> to
      have it deleted. <a className="link" href="#waitlist-privacy">Privacy details</a>
    </p>
  );
}

/** The full list, in plain words. Itemised data, purpose, who handles it, how long, your rights. */
export function PrivacyDetails() {
  const items: [string, React.ReactNode][] = [
    ["Who is responsible", "Daksh Sawhney, who builds Spectravo."],
    ["What is stored", "Your email address, your optional answer, the time you signed up, the page you came from and your IP address. Buttondown records the last three."],
    ["Why", "To tell you if a hosted Spectravo launches, and to judge demand (for example a count and the answers, without names). No ads, no selling, no sharing."],
    ["Who handles it", "Buttondown, a newsletter service in the United States (it stores the list for us and acts as our processor). Your data is therefore sent to and kept in the USA."],
    ["Confirming", "Buttondown emails you to confirm your address. Until you confirm, the address is stored but marked unconfirmed."],
    [
      "How long",
      "Until you unsubscribe or ask for deletion. Proposed, for Daksh to confirm: the list is deleted or re-confirmed when the hosted-version decision is made (planned for March 2027).",
    ],
    [
      "Your rights",
      <>Unsubscribe from any email we send, withdraw your consent at any time, and ask for a copy or for deletion by writing to <span className="whitespace-nowrap font-medium text-fg">{CONTACT}</span>. You can also complain to your data-protection authority.</>,
    ],
    ["Your answer", "Please don't put anything private in it."],
    ["Cookies", "This form sets none, and this page has no analytics or tracking scripts."],
  ];
  return (
    <div id="waitlist-privacy" className="wrap mt-10 scroll-mt-24">
      <div className="panel p-5 sm:p-7">
        <h3 className="text-[19px] font-[620] tracking-[-0.015em]">
          <DraftBadge />
          Privacy details
        </h3>
        <p className="mt-2 max-w-[44rem] text-[14.5px] leading-relaxed text-muted">
          This is a draft for Daksh&apos;s approval, not a final policy, and it is not legal advice. The form stays switched off until it is approved and a contact
          address is set.
        </p>
        <dl className="mt-5 grid gap-x-8 gap-y-4 sm:grid-cols-[11rem_minmax(0,1fr)]">
          {items.map(([k, v]) => (
            <div key={k} className="contents">
              <dt className="text-[14.5px] font-semibold">{k}</dt>
              <dd className="text-[14.5px] leading-relaxed text-muted">{v}</dd>
            </div>
          ))}
        </dl>
      </div>
    </div>
  );
}
