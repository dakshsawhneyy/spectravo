// A tiny Chrome driver (DevTools protocol over Node's built-in WebSocket), so the browser check needs no dependency (no Playwright/Puppeteer).
// Finds Chrome / Edge / Chromium (CHROME_PATH overrides), starts it headless with a throwaway profile and one page.
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function findChrome() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  const candidates =
    process.platform === "win32"
      ? ["C:/Program Files/Google/Chrome/Application/chrome.exe", "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe", "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "C:/Program Files/Microsoft/Edge/Application/msedge.exe"]
      : process.platform === "darwin"
        ? ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge", "/Applications/Chromium.app/Contents/MacOS/Chromium"]
        : ["/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/usr/bin/chromium", "/usr/bin/chromium-browser", "/snap/bin/chromium"];
  for (const c of candidates) if (fs.existsSync(c)) return c;
  if (process.platform !== "win32") {
    for (const name of ["google-chrome", "chromium", "chromium-browser"]) {
      const r = spawnSync("which", [name], { encoding: "utf8" });
      if (r.status === 0 && r.stdout.trim()) return r.stdout.trim();
    }
  }
  return null;
}

/** @returns an object with send/on/viewport/goto/eval/shot/key/emulate/close. */
export async function launchChrome({ port = 9355, width = 1440, height = 900 } = {}) {
  const exe = findChrome();
  if (!exe) throw new Error("Chrome, Edge or Chromium was not found. Set CHROME_PATH to its executable.");
  const userDir = fs.mkdtempSync(path.join(os.tmpdir(), "s189-chrome-"));
  const proc = spawn(exe, ["--headless=new", `--remote-debugging-port=${port}`, `--user-data-dir=${userDir}`, "--no-first-run", "--no-default-browser-check", "--disable-extensions", "about:blank"], { stdio: "ignore" });
  let list;
  for (let i = 0; i < 80; i++) {
    try {
      list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      if (list.some((t) => t.type === "page")) break;
    } catch {
      /* not up yet */
    }
    await sleep(250);
  }
  const target = list?.find((t) => t.type === "page");
  if (!target) {
    proc.kill();
    throw new Error("Chrome did not start (no page target on the debugging port)");
  }
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((res, rej) => {
    ws.onopen = res;
    ws.onerror = rej;
  });
  let id = 0;
  const pending = new Map();
  const handlers = new Map();
  ws.onmessage = (m) => {
    const d = JSON.parse(m.data);
    if (d.id && pending.has(d.id)) {
      const { res, rej } = pending.get(d.id);
      pending.delete(d.id);
      if (d.error) rej(new Error(JSON.stringify(d.error)));
      else res(d.result);
    } else if (d.method) for (const h of handlers.get(d.method) ?? []) h(d.params);
  };
  const send = (method, params = {}) =>
    new Promise((res, rej) => {
      const i = ++id;
      pending.set(i, { res, rej });
      ws.send(JSON.stringify({ id: i, method, params }));
    });
  const on = (ev, cb) => handlers.set(ev, [...(handlers.get(ev) ?? []), cb]);
  for (const d of ["Page", "Runtime", "Network", "Log", "Security"]) await send(`${d}.enable`);
  const api = {
    send,
    on,
    sleep,
    async viewport(w, h, mobile = false) {
      await send("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: 1, mobile });
    },
    async emulate(features) {
      await send("Emulation.setEmulatedMedia", { features });
    },
    async goto(url) {
      const loaded = new Promise((r) => on("Page.loadEventFired", r));
      await send("Page.navigate", { url });
      await Promise.race([loaded, sleep(20000)]);
      await sleep(700);
    },
    async eval(expr) {
      const r = await send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true });
      if (r.exceptionDetails) throw new Error("eval failed: " + JSON.stringify(r.exceptionDetails.exception?.description ?? r.exceptionDetails));
      return r.result.value;
    },
    async shot(file) {
      const r = await send("Page.captureScreenshot", { format: "png" });
      fs.writeFileSync(file, Buffer.from(r.data, "base64"));
      return file;
    },
    async key(key, code, text) {
      const vk = { Tab: 9, Enter: 13, " ": 32 }[key] ?? 0;
      await send("Input.dispatchKeyEvent", { type: text ? "keyDown" : "rawKeyDown", key, code, windowsVirtualKeyCode: vk, text });
      await send("Input.dispatchKeyEvent", { type: "keyUp", key, code, windowsVirtualKeyCode: vk });
    },
    async close() {
      try {
        ws.close();
      } catch {
        /* already closed */
      }
      proc.kill();
      await sleep(400);
      try {
        fs.rmSync(userDir, { recursive: true, force: true });
      } catch {
        /* the profile folder can be locked for a moment; it is in the temp folder */
      }
    },
  };
  await api.viewport(width, height);
  return api;
}
