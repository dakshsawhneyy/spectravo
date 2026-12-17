import Image, { type StaticImageData } from "next/image";
import buddyFailed from "@/app/sv/art/buddy-failed.webp";
import buddyLive from "@/app/sv/art/buddy-live.webp";
import buddyPost from "@/app/sv/art/buddy-post.webp";
import buddyRetrying from "@/app/sv/art/buddy-retrying.webp";
import buddyScheduled from "@/app/sv/art/buddy-scheduled.webp";
import buddyUnsure from "@/app/sv/art/buddy-unsure.webp";
import faceFailed from "@/app/sv/art/face-failed.webp";
import faceLive from "@/app/sv/art/face-live.webp";
import facePost from "@/app/sv/art/face-post.webp";
import faceRetrying from "@/app/sv/art/face-retrying.webp";
import faceScheduled from "@/app/sv/art/face-scheduled.webp";
import faceUnsure from "@/app/sv/art/face-unsure.webp";

// The six buddies (original characters made with Gemini by Daksh Sawhney; website_assets/buddies). Static imports, so they
// are bundled with the app (no public folder, no image optimiser: next.config has images.unoptimized).
export type ArtKey = "post" | "scheduled" | "retrying" | "live" | "failed" | "unsure";

const BUDDY: Record<ArtKey, StaticImageData> = { post: buddyPost, scheduled: buddyScheduled, retrying: buddyRetrying, live: buddyLive, failed: buddyFailed, unsure: buddyUnsure };
const FACE: Record<ArtKey, StaticImageData> = { post: facePost, scheduled: faceScheduled, retrying: faceRetrying, live: faceLive, failed: faceFailed, unsure: faceUnsure };

/** The state names the screens use -> the art file that tells it. */
export function artFor(state: string): ArtKey {
  switch (state) {
    case "scheduled":
    case "queued":
      return "scheduled";
    case "retrying":
    case "publishing":
    case "unknown":
    case "sending":
      return "retrying";
    case "live":
    case "published":
      return "live";
    case "failed":
    case "missed":
      return "failed";
    case "unsure":
    case "cancelled":
    case "paused":
      return "unsure";
    default:
      return "post";
  }
}

export function Buddy({ art, className, width }: { art: ArtKey; className?: string; width?: number }) {
  const src = BUDDY[art];
  return <Image src={src} alt="" aria-hidden="true" className={className} loading="eager" width={width} height={width ? Math.round((width * src.height) / src.width) : undefined} unoptimized />;
}

export function Face({ art, className, size }: { art: ArtKey; className?: string; size?: number }) {
  return <Image src={FACE[art]} alt="" aria-hidden="true" className={className} loading="eager" width={size} height={size} unoptimized />;
}
