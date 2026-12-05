# spectravo.dev (website)

The one-page landing site for Spectravo. Static Next.js export, separate from the app.

```bash
cd website
npm install
npm run dev      # http://localhost:4321
npm run build    # writes ./out (plain static files, host anywhere)
```

Rules for this site (see `C:\spectravo\shared\website-design-direction.md` in the ops workspace):

- **Every claim is true today, or labelled as planned.** Platform badges say what works now.
- **The status demo and the phone notifications use the app's real wording code** (`../src/lib/status.ts`,
  `../src/providers/bluesky-errors.ts`, `../src/lib/alert-message.ts`). If the app's words change, the site changes
  with the next build. These files must stay pure (no network, database or env imports) so the site builds with only
  `cd website && npm install && npm run build`.
- **No invented numbers.** No star counts, user counts or testimonials until they are real.
- Not a clone of any reference site: own layout, own copy, Geist only, green primary.
