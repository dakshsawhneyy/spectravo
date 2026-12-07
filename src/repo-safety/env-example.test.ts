import { describe, expect, it } from "vitest";
import { lintEnvExample, parseEnvExample } from "./env-example";
import { readRepoFile } from "./repo";

describe("62b .env.example", () => {
  const real = readRepoFile(".env.example");

  it("the real file is placeholders only, with no change-me anywhere", () => {
    expect(lintEnvExample(real)).toEqual([]);
  });

  it("POSTGRES_PASSWORD is empty and the host DATABASE_URL uses the YOUR_DB_PASSWORD placeholder", () => {
    const lines = parseEnvExample(real);
    expect(lines.find((l) => l.key === "POSTGRES_PASSWORD")?.value).toBe("");
    expect(lines.find((l) => l.key === "DATABASE_URL")?.value).toContain(":YOUR_DB_PASSWORD@");
  });

  // ---- break-it: the lint must complain when someone puts the old default, or a real-looking value, back ----
  const withLine = (from: string, to: string) => real.replace(from, to);

  it("fails when change-me comes back (password key)", () => {
    expect(lintEnvExample(withLine("POSTGRES_PASSWORD=", "POSTGRES_PASSWORD=change-me")).join("\n")).toMatch(/POSTGRES_PASSWORD[\s\S]*empty|change-me/);
  });

  it("fails when change-me comes back inside DATABASE_URL, or only in a comment", () => {
    const url = real.match(/^DATABASE_URL=.*$/m)?.[0] ?? "";
    const bad = real.replace(url, url.replace("YOUR_DB_PASSWORD", "change-me"));
    expect(lintEnvExample(bad).join("\n")).toMatch(/DATABASE_URL|change-me/);
    expect(lintEnvExample(`${real}\n# the default used to be change-me\n`).join("\n")).toMatch(/change-me/);
  });

  it("fails on a real-looking key, a password, a webhook, a topic", () => {
    for (const [key, value] of [
      ["ENCRYPTION_KEY", "abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG="],
      ["POSTGRES_PASSWORD", "hunter2hunter2"],
      ["DISCORD_WEBHOOK_URL", "https://example.com/hook"],
      ["NTFY_TOPIC", "some-topic-name"],
      ["NTFY_TOKEN", "tk_something"],
    ] as const) {
      const bad = real.replace(new RegExp(`^${key}=.*$`, "m"), `${key}=${value}`);
      expect(lintEnvExample(bad).length, key).toBeGreaterThan(0);
    }
  });

  it("fails on an unknown non-empty value and on a database URL with a real-looking password", () => {
    expect(lintEnvExample(`${real}\nSOMETHING_NEW=value\n`).join("\n")).toMatch(/SOMETHING_NEW/);
    const url = real.match(/^DATABASE_URL=.*$/m)?.[0] ?? "";
    expect(lintEnvExample(real.replace(url, "DATABASE_URL=postgres://spectravo:" + "Xk3nQ8vL2mZp9RtW" + "@localhost:5432/spectravo")).join("\n")).toMatch(/DATABASE_URL/);
  });

  it("an empty file is reported, not accepted", () => {
    expect(lintEnvExample("").join()).toMatch(/no KEY=value/);
  });
});
