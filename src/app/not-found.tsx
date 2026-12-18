import Link from "next/link";

// Our own 404 page. Next.js's built-in one carries an inline <style> block with no nonce, which the Content-Security-Policy (src/proxy.ts)
// correctly refuses (a CSP violation on every 404). This one is plain markup and uses the app's stylesheet classes only.
export default function NotFound() {
  return (
    <main className="mx-auto flex w-full max-w-md flex-1 flex-col justify-center gap-4 px-6 py-24">
      <h1 className="text-3xl font-semibold tracking-tight">Page not found</h1>
      <p className="text-sm text-muted-foreground">There is nothing at this address.</p>
      <p>
        <Link href="/" className="underline">
          Back to Spectravo
        </Link>
      </p>
    </main>
  );
}
