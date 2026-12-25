import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import pricing from "../assets/usage-pricing.cjs";

const binding = "__codexUsageMonitorSavePricing";
const limit = 64 * 1024;
const fields = new Set(["number", "requests", "turn", "turnCost", "total", "cost", "hit", "speed",
  "input", "cached", "output", "reasoning"]);

function normalize(value) {
  const validated = pricing.validate(value?.rules);
  if (!validated || !Array.isArray(value.fields) || !value.fields.length ||
      !value.fields.every(id => fields.has(id)) ||
      (value.enabled !== undefined && typeof value.enabled !== "boolean")) return null;
  return { rules: validated.rules, fields: [...new Set(value.fields)], enabled: value.enabled === true };
}

// Share the per-user settings directory, but only create the optional turn
// preferences file when a user explicitly saves their settings.
export async function createPricingStore(uiSettingsPath, windows = () => []) {
  const file = path.join(path.dirname(uiSettingsPath), "turn-pricing.json");
  let value = null;
  let error = "";
  try {
    const stat = await fs.stat(file);
    if (!stat.isFile() || stat.size > limit) throw new Error();
    const raw = JSON.parse((await fs.readFile(file, "utf8")).replace(/^\uFEFF/, ""));
    value = normalize(raw);
    if (!value) throw new Error();
  } catch (reason) {
    if (reason.code !== "ENOENT") error = "无法读取 turn-pricing.json，已保留原文件。请检查文件后重启监视器。";
  }
  let pending = Promise.resolve();
  function enqueue(task) {
    const result = pending.then(task);
    pending = result.catch(() => {});
    return result;
  }

  async function persist(next) {
    if (error) throw new Error(error);
    await fs.mkdir(path.dirname(file), { recursive: true });
    const temp = file + "." + randomUUID() + ".tmp";
    try {
      await fs.writeFile(temp, JSON.stringify(next, null, 2) + "\n", { encoding: "utf8", flag: "wx" });
      await fs.rename(temp, file);
    } finally {
      await fs.rm(temp, { force: true }).catch(() => {});
    }
    value = next;
  }

  function notify(session, id, message) {
    const args = [value, id, message].map(item => JSON.stringify(item)).join(",");
    return session.evaluate(`window.__CODEX_USAGE_MONITOR_STATE__?.applyPricing?.(${args})`);
  }

  return {
    flush: () => pending,
    async seed() {
      await pending;
      return "window.__CODEX_MONITOR_PRICING__ = " + JSON.stringify({ value, error }) + ";\n";
    },
    async attach(session) {
      session.pricingStore = this;
      session.on("Runtime.bindingCalled", ({ name, payload }) => {
        if (name !== binding || typeof payload !== "string" || Buffer.byteLength(payload) > limit) return;
        let request;
        try { request = JSON.parse(payload); } catch { return; }
        if (typeof request?.id !== "string" || !/^[a-f0-9-]{36}$/.test(request.id)) return;
        const next = normalize(request.settings);
        enqueue(async () => {
          if (JSON.stringify(request.base) !== JSON.stringify(value)) {
            await notify(session, request.id, "其他窗口已更新配置，请取消并重新打开计费设置。").catch(() => {});
            return;
          }
          try {
            if (!next) throw new Error();
            await persist(next);
          } catch {
            const message = error || "无法保存计费设置，请检查单价和本地目录写入权限。";
            await notify(session, request.id, message).catch(() => {});
            return;
          }
          // Acknowledge only after the rename and mirror the saved values to other windows.
          await Promise.allSettled([...new Set([session, ...windows()])].map(target =>
            notify(target, target === session ? request.id : null, "")));
        });
      });
      await session.send("Runtime.addBinding", { name: binding });
    },
  };
}
