import { Button } from "@/components/ui/button";

// A deliberately plain home page. The real UI starts in later milestones.
export default function Home() {
  return (
    <main className="mx-auto flex w-full max-w-xl flex-1 flex-col justify-center gap-6 px-6 py-24">
      <h1 className="text-4xl font-semibold tracking-tight">Spectravo</h1>
      <p className="text-lg text-muted-foreground">
        Write once, post to X, LinkedIn and Bluesky. Run it yourself.
      </p>
      <p>
        Not usable yet. This is the skeleton: web, worker and database are
        running. Built in public.
      </p>
      <div className="flex gap-3">
        <Button
          nativeButton={false}
          render={<a href="/api/health" />}
          variant="outline"
        >
          Check health
        </Button>
        <Button
          nativeButton={false}
          render={<a href="https://github.com/dakshsawhneyy/spectravo" />}
        >
          Follow the build
        </Button>
      </div>
    </main>
  );
}
