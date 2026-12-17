import { Art } from "./art";
import { PrivacyDetails, PrivacyLine } from "./waitlist-privacy";
import { WAITLIST_ACTION, WAITLIST_LIVE } from "~/lib/site";

// "Want a hosted version?": a plain HTML form that POSTs to Buttondown's embed-subscribe URL (S-144 option C). No fetch and
// no script: the visitor lands on a Buttondown page to confirm, which is what Buttondown's docs ask for.
// While WAITLIST_LIVE is false (no Buttondown username / contact yet, or privacy text not approved; see src/lib/site.ts) the whole form is disabled and has
// no action URL, so nothing can be submitted, and a visible note says so.
// The optional answer is stored by Buttondown as subscriber metadata ("metadata__<key>" field), next to the email.
const QUESTION = "Which platforms would you want, and what would you pay per month?";

export function Waitlist() {
  const live = WAITLIST_LIVE;
  return (
    <section id="hosted" className="scroll-mt-20 py-20 sm:py-24" aria-labelledby="hosted-title">
      <div className="wrap grid gap-10 lg:grid-cols-[minmax(0,0.8fr)_minmax(0,1.2fr)] lg:gap-16">
        <div>
          <Art name="buddy-retrying" label="the sweatband buddy" className="mb-4 size-[110px] -rotate-6" />
          <h2 id="hosted-title" className="h2 max-w-[16ch]">
            Want a hosted version?
          </h2>
          <p className="lead mt-4 max-w-[30rem]">
            The first release (v0.1) is self-hosted only, and a hosted version is not built or launched. If you&apos;d want someone else to run it, leave your email: that is how we
            find out whether to build one.
          </p>
        </div>

        <div className="panel p-5 sm:p-7">
          {live ? null : (
            <p id="waitlist-status" className="mb-5 rounded-xl bg-warn-soft p-3 text-[14.5px] font-medium leading-snug text-warn">
              <strong className="font-semibold">Not live yet.</strong> This form is switched off. The sign-up list it sends to hasn&apos;t been set up, so nothing you type can be sent.
            </p>
          )}
          {/* No action attribute until live: a disabled form with a real URL would still name a (placeholder) address. */}
          <form method="post" action={live ? WAITLIST_ACTION : undefined} aria-describedby={live ? "waitlist-privacy-line" : "waitlist-status waitlist-privacy-line"}>
            <fieldset disabled={!live} className="grid min-w-0 gap-5 border-0 p-0">
              <legend className="sr-only">Join the hosted-version waitlist</legend>
              <div>
                <label htmlFor="waitlist-email" className="mb-1.5 block text-[15px] font-medium">
                  Email
                </label>
                <input id="waitlist-email" className="field" type="email" name="email" autoComplete="email" inputMode="email" required placeholder="you@example.com" />
              </div>
              <div>
                <label htmlFor="waitlist-answer" className="mb-1.5 block text-[15px] font-medium">
                  {QUESTION} <span className="font-normal text-muted">(optional)</span>
                </label>
                <textarea id="waitlist-answer" className="field" name="metadata__platforms_and_price" rows={3} maxLength={300} />
              </div>
              <input type="hidden" name="embed" value="1" />
              <input type="hidden" name="metadata__source" value="website-hosted-waitlist" />
              <div>
                <button type="submit" className="btn btn-primary w-full sm:w-auto" disabled={!live}>
                  Join the hosted waitlist
                </button>
              </div>
            </fieldset>
          </form>
          <PrivacyLine />
        </div>
      </div>
      <PrivacyDetails />
    </section>
  );
}
