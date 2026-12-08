/* 在真实 Chromium（与 Obsidian 相同的渲染内核）里加载构建产物，做端到端验证 */
const path = require("node:path");
const fs = require("node:fs");
const { chromium } = require("playwright");

const ROOT = path.resolve(__dirname, "..");
const REFERENCE = {
  "attachments/photo.heic": [
    [320, 350, [240, 179, 60]],
    [250, 250, [240, 179, 60]],
    [700, 400, [18, 26, 39]],
    [1100, 700, [18, 26, 39]],
  ],
};

function fixturePath(file) {
  return path.join(ROOT, "test/fixtures", file);
}

function hasFixture(file) {
  return fs.existsSync(fixturePath(file));
}

function b64(file) {
  return fs.readFileSync(fixturePath(file)).toString("base64");
}

(async () => {
  const executablePath = process.env.CHROMIUM_PATH;
  const browser = await chromium.launch({
    ...(executablePath ? { executablePath } : {}),
    args: ["--no-sandbox", "--disable-dev-shm-usage"],
  });
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });

  const errors = [];
  page.on("pageerror", (e) => errors.push("pageerror: " + e.message));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push("console.error: " + m.text());
  });

  await page.setContent(
    `<!doctype html><html><head><meta charset="utf-8">
     <style>html,body{margin:0;background:#1e1e1e;font-family:system-ui}</style>
     </head><body><div id="root"></div></body></html>`
  );

  await page.addScriptTag({ path: path.join(__dirname, "obsidian-stub.js") });
  await page.addStyleTag({ path: path.join(ROOT, "styles.css") });
  await page.addScriptTag({
    content: `
      window.module = { exports: {} };
      window.exports = window.module.exports;
      window.require = function (name) {
        if (name === "obsidian") return window.__obsidian;
        throw new Error("unexpected require: " + name);
      };
    `,
  });

  const t0 = Date.now();
  await page.addScriptTag({ path: path.join(ROOT, "main.js") });
  const loadMs = Date.now() - t0;

  const pluginLoaded = await page.evaluate(() => {
    const exp = window.module.exports;
    const P = exp && (exp.default || exp);
    return { hasDefault: typeof P === "function", keys: Object.keys(exp || {}) };
  });
  console.log("① 产物加载：", loadMs + "ms", JSON.stringify(pluginLoaded));

  /* ---------- ② 解码 + 像素正确性 ---------- */
  const decodeResult = await page.evaluate(async (payload) => {
    const bytes = Uint8Array.from(atob(payload.b64), (c) => c.charCodeAt(0));
    const app = window.__makeApp({ "attachments/photo.heic": bytes });
    const PluginClass = window.module.exports.default || window.module.exports;
    const plugin = new PluginClass(app, app.manifest);
    await plugin.onload();
    window.__plugin = plugin;
    window.__app = app;

    const file = app.vault.getAbstractFileByPath("attachments/photo.heic");
    const t = performance.now();
    const result = await plugin.resolveImage(file);
    const decodeMs = Math.round(performance.now() - t);

    const img = new Image();
    img.src = result.url;
    await img.decode();
    const canvas = document.createElement("canvas");
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    const ctx = canvas.getContext("2d");
    ctx.drawImage(img, 0, 0);

    const points = payload.points.map(([x, y]) => {
      const d = ctx.getImageData(x, y, 1, 1).data;
      return [x, y, [d[0], d[1], d[2]], d[3]];
    });

    // 二次命中缓存
    const t2 = performance.now();
    const again = await plugin.resolveImage(file);
    const cacheMs = Math.round(performance.now() - t2);

    return {
      width: result.width,
      height: result.height,
      mime: result.mime,
      bytes: result.bytes,
      decodeMs,
      nativeSize: [img.naturalWidth, img.naturalHeight],
      points,
      cachedHit: { cached: again.cached, url: again.url === result.url, cacheMs },
    };
  }, { b64: b64("sample.heic"), points: REFERENCE["attachments/photo.heic"].map(([x, y]) => [x, y]) });

  console.log("② 解码结果：", JSON.stringify({ ...decodeResult, points: undefined }));

  let pixelOk = true;
  for (let i = 0; i < decodeResult.points.length; i++) {
    const [x, y, got] = decodeResult.points[i];
    const want = REFERENCE["attachments/photo.heic"][i][2];
    const diff = Math.max(...got.map((v, k) => Math.abs(v - want[k])));
    if (diff > 16) {
      pixelOk = false;
      console.log(`   ✗ 像素 (${x},${y}) 期望 ${want} 实际 ${got} 差异 ${diff}`);
    } else {
      console.log(`   ✓ 像素 (${x},${y}) 期望 ${want} 实际 ${got} 差异 ${diff}`);
    }
  }

  /* ---------- ③ 预览视图 ---------- */
  const viewResult = await page.evaluate(async () => {
    const app = window.__app;
    const plugin = window.__plugin;
    const factory = plugin._views["heic-preview-view"];
    if (!factory) return { error: "view 未注册" };

    const view = factory({ view: null });
    const host = document.getElementById("root");
    host.style.cssText = "position:relative;width:1000px;height:640px;overflow:hidden";
    view.containerEl.style.cssText = "position:relative;width:1000px;height:640px";
    view.contentEl.style.cssText = "position:relative;width:1000px;height:640px";
    host.appendChild(view.containerEl);

    await view.onOpen();
    const file = app.vault.getAbstractFileByPath("attachments/photo.heic");
    await view.onLoadFile(file);
    await new Promise((r) => setTimeout(r, 300));

    const img = view.contentEl.querySelector("img");
    const stage = view.contentEl.querySelector(".heic-preview-stage");
    window.__view = view;
    return {
      hasImg: !!img,
      loaded: img ? img.classList.contains("is-loaded") : false,
      natural: img ? [img.naturalWidth, img.naturalHeight] : null,
      transform: img ? getComputedStyle(img).transform : null,
      zoom: img ? Number(img.style.getPropertyValue("--heic-scale")) : null,
      stage: stage ? [stage.clientWidth, stage.clientHeight] : null,
      badge: view.contentEl.querySelector(".heic-preview-badge")?.textContent,
      error: view.contentEl.querySelector(".heic-preview-error")?.textContent ?? null,
    };
  });
  console.log("③ 预览视图：", JSON.stringify(viewResult));

  await page.screenshot({ path: path.join(__dirname, "shot-view.png"), clip: { x: 0, y: 0, width: 1000, height: 640 } });

  /* ---------- ④ 交互：滚轮缩放 / 双击 ---------- */
  const interact = await page.evaluate(async () => {
    const view = window.__view;
    const stage = view.contentEl.querySelector(".heic-preview-stage");
    const img = view.contentEl.querySelector("img");
    const rect = stage.getBoundingClientRect();
    const readScale = (el) => Number(el.style.getPropertyValue("--heic-scale"));
    const before = readScale(img);
    stage.dispatchEvent(
      new WheelEvent("wheel", {
        deltaY: -240,
        clientX: rect.left + rect.width / 2,
        clientY: rect.top + rect.height / 2,
        bubbles: true,
        cancelable: true,
      })
    );
    const after = readScale(img);

    stage.dispatchEvent(new MouseEvent("dblclick", { clientX: rect.left + 300, clientY: rect.top + 200, bubbles: true }));
    const afterDbl = readScale(img);
    return {
      beforeScale: before,
      afterScale: after,
      afterDblScale: afterDbl,
      zoomedIn: after > before,
      backToFit: Math.abs(afterDbl - 0.8) < 0.02,
    };
  });
  console.log("④ 交互：", JSON.stringify(interact));

  /* ---------- ⑤ 笔记内嵌 ![[photo.heic]] ---------- */
  const embed = await page.evaluate(async () => {
    const plugin = window.__plugin;
    const host = document.createElement("div");
    host.className = "markdown-preview-view";
    host.innerHTML = '<span class="internal-embed" src="photo.heic" alt="photo.heic|300">photo.heic</span>';
    document.body.appendChild(host);
    plugin.scanEmbeds(host, "notes/demo.md");
    await new Promise((r) => setTimeout(r, 1200));
    const node = host.querySelector(".internal-embed");
    const img = node?.querySelector("img");
    return {
      containerHandled: node?.dataset.heicHandled === "1",
      hasImg: !!img,
      loaded: img ? img.naturalWidth > 0 : false,
      width: img?.getAttribute("width"),
      src: img ? img.src.slice(0, 5) : null,
      error: node?.querySelector(".heic-embed-error")?.textContent ?? null,
    };
  });
  console.log("⑤ 内嵌：", JSON.stringify(embed));

  /* ---------- ⑥ 转 PNG ---------- */
  const converted = await page.evaluate(async () => {
    const app = window.__app;
    const plugin = window.__plugin;
    const before = app.__files().length;
    const file = app.vault.getAbstractFileByPath("attachments/photo.heic");
    await plugin.convertToPng(file);
    await new Promise((r) => setTimeout(r, 500));
    const files = app.__files();
    const target = files.find((f) => f.endsWith("photo.png"));
    if (!target) return { ok: false, files };
    const bytes = app.__read(target);
    const blob = new Blob([bytes], { type: "image/png" });
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.src = url;
    await img.decode();
    return {
      ok: true,
      target,
      size: bytes.byteLength,
      dims: [img.naturalWidth, img.naturalHeight],
      added: files.length - before,
      notices: window.__notices ?? [],
    };
  });
  console.log("⑥ 转 PNG：", JSON.stringify(converted));

  /* ---------- ⑦ 磁盘缓存 ---------- */
  const cache = await page.evaluate(async () => {
    const app = window.__app;
    const plugin = window.__plugin;
    const files = app.__files().filter((f) => f.includes("/cache/"));
    const stats = await plugin.getCacheStats();
    return { files: files.slice(0, 4), count: files.length, stats };
  });
  console.log("⑦ 磁盘缓存：", JSON.stringify(cache));

  /* ---------- ⑧ 输出格式 / 降采样 / 真实 iPhone 样张 ---------- */
  const hasIphone = hasFixture("real1.heic");
  const variants = await page.evaluate(async (payload) => {
    const app = window.__app;
    const plugin = window.__plugin;
    const file = app.vault.getAbstractFileByPath("attachments/photo.heic");

    plugin.settings.format = "png";
    const png = await plugin.resolveImage(file);

    plugin.settings.format = "auto";
    plugin.settings.maxEdge = 600;
    const small = await plugin.resolveImage(file);

    let iphone = null;
    if (payload.iphone) {
      const iphoneBytes = Uint8Array.from(atob(payload.iphone), (c) => c.charCodeAt(0));
      const iphoneFile = app.__seed("attachments/iphone.heic", iphoneBytes);
      plugin.settings.maxEdge = 0;
      const result = await plugin.resolveImage(iphoneFile);
      iphone = { size: [result.width, result.height], mime: result.mime };
    }

    return {
      png: { mime: png.mime, size: [png.width, png.height], bytes: png.bytes },
      small: { mime: small.mime, size: [small.width, small.height] },
      iphone,
    };
  }, { iphone: hasIphone ? b64("real1.heic") : null });
  if (!hasIphone) {
    console.log("   (跳过 iPhone 样张用例：test/fixtures/real1.heic 不存在)");
  }
  console.log("⑧ 变体：", JSON.stringify(variants));

  /* ---------- ⑨ 损坏文件：错误态 + WASM 不应被打挂 ---------- */
  const corrupt = await page.evaluate(async () => {
    const app = window.__app;
    const plugin = window.__plugin;
    const bytes = new Uint8Array(4096);
    for (let i = 0; i < bytes.length; i++) bytes[i] = (i * 37 + 11) % 256;
    const file = app.__seed("attachments/broken.heic", bytes);

    const factory = plugin._views["heic-preview-view"];
    const view = factory({ view: null });
    view.containerEl.style.cssText = "position:relative;width:600px;height:300px";
    document.body.appendChild(view.containerEl);
    await view.onOpen();
    await view.onLoadFile(file);
    await new Promise((r) => setTimeout(r, 400));
    const err = view.contentEl.querySelector(".heic-preview-error");

    const wrap = document.createElement("div");
    wrap.innerHTML = '<span class="internal-embed" src="broken.heic">x</span>';
    document.body.appendChild(wrap);
    plugin.scanEmbeds(wrap, "");
    await new Promise((r) => setTimeout(r, 900));
    const embedErr = wrap.querySelector(".heic-embed-error");

    // 损坏文件之后再解一张正常图，验证解码器仍然可用
    const good = app.vault.getAbstractFileByPath("attachments/photo.heic");
    const again = await plugin.resolveImage(good);

    return {
      viewErrorShown: !!err && err.style.display !== "none",
      viewErrorText: (err?.textContent ?? "").slice(0, 60),
      embedErrorShown: !!embedErr,
      decoderStillWorks: again.width === 1200,
    };
  });
  console.log("⑨ 损坏文件：", JSON.stringify(corrupt));

  console.log("\n页面错误：", errors.length ? errors : "无");

  const pass =
    pluginLoaded.hasDefault &&
    decodeResult.nativeSize[0] === 1200 &&
    decodeResult.nativeSize[1] === 800 &&
    pixelOk &&
    viewResult.hasImg &&
    viewResult.loaded &&
    interact.zoomedIn &&
    interact.backToFit &&
    embed.hasImg &&
    embed.loaded &&
    converted.ok &&
    converted.dims[0] === 1200 &&
    cache.count > 0 &&
    variants.png.mime === "image/png" &&
    variants.small.size[0] === 600 &&
    variants.small.size[1] === 400 &&
    (!variants.iphone ||
      (variants.iphone.size[0] === 1440 && variants.iphone.size[1] === 960)) &&
    corrupt.viewErrorShown &&
    corrupt.embedErrorShown &&
    corrupt.decoderStillWorks &&
    errors.length === 0;

  console.log("\n===== 总体结果：", pass ? "PASS" : "FAIL", "=====");
  await browser.close();
  process.exit(pass ? 0 : 1);
})().catch((error) => {
  console.error("测试崩溃：", error);
  process.exit(1);
});
