// The words on the sign-in screen after a refusal. Pure (no server code), so the page and the tests share it.
// One sentence for every kind of lockout (this email, this address, everybody): it never says WHICH rule fired, so it cannot be used to
// find out whether an email has an account.

/** `w` is the wait in minutes taken from the address bar. It is attacker-editable, so only a whole number from 1 to 15 is believed. */
export function lockedMessage(w: string | undefined): string {
  const n = /^\d{1,2}$/.test(w ?? "") ? Number(w) : NaN;
  const minutes = Number.isInteger(n) && n >= 1 && n <= 15 ? n : 15;
  return `Too many sign-in attempts. Wait about ${minutes} ${minutes === 1 ? "minute" : "minutes"} and try again. If you are the owner and cannot wait, see docs/security.md (recovery from a lockout).`;
}
