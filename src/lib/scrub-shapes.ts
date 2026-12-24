// The part of scrub() that needs no configuration: blank anything shaped like a login token or a Discord webhook.
// Pure (no env, no network), so the status words (status-words.ts) can use it on the website too. alerts.ts's scrub()
// calls this first, then blanks the configured secrets, exactly as before.

const JWT_RE = /eyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]*/g;
const DISCORD_HOOK_RE = /https?:\/\/(?:[a-z0-9-]+\.)?discord(?:app)?\.com\/api\/(?:v\d+\/)?webhooks\/\S+/gi;
const BEARER_RE = /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi;

/** Blank anything that looks like a login token or webhook. Order and patterns are the ones scrub() always had. */
export function scrubShapes(text: string): string {
  return text.replace(JWT_RE, "[hidden]").replace(DISCORD_HOOK_RE, "[hidden]").replace(BEARER_RE, "[hidden]");
}
