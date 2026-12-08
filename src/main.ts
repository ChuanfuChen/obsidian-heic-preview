import {
  Notice,
  Plugin,
  PluginSettingTab,
  Setting,
  TFile,
  WorkspaceLeaf,
  normalizePath,
} from "obsidian";
import { convertHeicToPng, decodeHeic, rawToBlob } from "./decode";
import { DiskCache, DiskMeta, MemoryCache, hashString } from "./cache";
import { setCss } from "./dom";
import { HeicImageView, VIEW_TYPE_HEIC } from "./view";
import { DEFAULT_SETTINGS, HeicSettings, ImageResolver, ResolvedImage } from "./types";

const HEIC_EXTENSIONS = ["heic", "heif", "hif"];
const HEIC_URL_RE = /\.(heic|heif|hif)(?:[?#]|$)/i;
const MEMORY_LIMIT_BYTES = 192 * 1024 * 1024;

function isHeicPath(path: string): boolean {
  return HEIC_URL_RE.test(path);
}

function formatBytes(bytes: number): string {
  if (!bytes) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  const index = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  const value = bytes / Math.pow(1024, index);
  return `${value >= 10 || index === 0 ? Math.round(value) : value.toFixed(1)} ${units[index]}`;
}

/** 从 app://<vault>/<encoded-path> 中取回仓库相对路径 */
function pathFromAppUrl(src: string): string | null {
  const match = /^app:\/\/[^/]+\/(.+)$/.exec(src);
  if (!match) return null;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return match[1];
  }
}

/** 解析 ![[a.heic|300]] / ![[a.heic|300x200]] 里的尺寸 */
function parseEmbedSize(text: string | null): { width?: number; height?: number } {
  if (!text) return {};
  const match = /\|(\d+)(?:x(\d+))?/.exec(text);
  if (!match) return {};
  const width = Number.parseInt(match[1], 10);
  const height = match[2] ? Number.parseInt(match[2], 10) : undefined;
  return Number.isFinite(width) ? { width, height } : {};
}

export default class HeicPreviewPlugin extends Plugin implements ImageResolver {
  settings: HeicSettings = { ...DEFAULT_SETTINGS };

  private memory!: MemoryCache;
  private diskCache: DiskCache | null = null;
  private inflight = new Map<string, Promise<ResolvedImage>>();
  private decodeQueue: Promise<unknown> = Promise.resolve();
  private lastPrune = 0;
  private observers = new Map<Document, MutationObserver>();
  private scanQueue = new Set<HTMLElement>();
  private scanTimer: number | null = null;

  async onload(): Promise<void> {
    await this.loadSettings();

    this.memory = new MemoryCache(MEMORY_LIMIT_BYTES);
    this.setupDiskCache();

    // 1) 注册自定义视图 + 扩展名映射：点击文件即可打开
    this.registerView(VIEW_TYPE_HEIC, (leaf: WorkspaceLeaf) => new HeicImageView(leaf, this));
    this.registerExtensions(HEIC_EXTENSIONS, VIEW_TYPE_HEIC);

    // 2) 接管笔记里的嵌入
    this.registerMarkdownPostProcessor((el, ctx) => this.scanEmbeds(el, ctx.sourcePath));

    // 3) Live Preview / 动态渲染兜底
    this.app.workspace.onLayoutReady(() => {
      this.mountObserver(activeDocument);
      this.scanEmbeds(activeDocument.body, this.activeSourcePath());
      void this.pruneDiskCache();
    });

    // 3b) 弹出窗口（Obsidian 的 popout window 有独立 document）
    this.registerEvent(
      this.app.workspace.on("window-open", (_workspaceWindow, win) => {
        this.mountObserver(win.document);
        this.scanEmbeds(win.document.body, this.activeSourcePath());
      })
    );

    // 4) 命令
    this.addCommand({
      id: "convert-heic-to-png",
      name: "将当前 HEIC 图片转换为 PNG",
      checkCallback: (checking) => {
        const file = this.app.workspace.getActiveFile();
        if (!file || !HEIC_EXTENSIONS.includes(file.extension.toLowerCase())) return false;
        if (!checking) void this.convertToPng(file);
        return true;
      },
    });

    this.addCommand({
      id: "clear-heic-cache",
      name: "清空 HEIC 预览缓存",
      callback: () => void this.clearAllCache(true),
    });

    // 5) 文件右键菜单
    this.registerEvent(
      this.app.workspace.on("file-menu", (menu, file) => {
        if (!(file instanceof TFile)) return;
        if (!HEIC_EXTENSIONS.includes(file.extension.toLowerCase())) return;
        menu.addItem((item) =>
          item
            .setTitle("转换为 PNG")
            .setIcon("image-file")
            .onClick(() => void this.convertToPng(file))
        );
      })
    );

    this.addSettingTab(new HeicSettingTab(this));
    this.register(() => this.disconnectObservers());
  }

  onunload(): void {
    this.disconnectObservers();
    this.memory?.clear();
  }

  private disconnectObservers(): void {
    for (const observer of this.observers.values()) observer.disconnect();
    this.observers.clear();
  }

  /* ----------------------------- 设置 ----------------------------- */

  async loadSettings(): Promise<void> {
    const saved = (await this.loadData()) as Partial<HeicSettings> | null;
    this.settings = { ...DEFAULT_SETTINGS, ...(saved ?? {}) };
  }

  async saveSettings(): Promise<void> {
    await this.saveData(this.settings);
    // 输出参数变了，内存缓存里的旧图不能再复用
    this.memory.clear();
  }

  getSettings(): HeicSettings {
    return this.settings;
  }

  /* ---------------------------- 磁盘缓存 ---------------------------- */

  private setupDiskCache(): void {
    const dir = this.manifest.dir ? normalizePath(`${this.manifest.dir}/cache`) : null;
    if (!dir) {
      this.diskCache = null;
      return;
    }
    this.diskCache = new DiskCache(
      this.app.vault.adapter,
      dir,
      Math.max(64, this.settings.diskCacheLimitMB) * 1024 * 1024
    );
  }

  private async pruneDiskCache(force = false): Promise<void> {
    if (!this.diskCache || !this.settings.diskCache) return;
    const now = Date.now();
    if (!force && now - this.lastPrune < 60_000) return;
    this.lastPrune = now;
    this.diskCache = new DiskCache(
      this.app.vault.adapter,
      normalizePath(`${this.manifest.dir}/cache`),
      Math.max(64, this.settings.diskCacheLimitMB) * 1024 * 1024
    );
    await this.diskCache.prune();
  }

  async getCacheStats(): Promise<{ count: number; bytes: number }> {
    if (!this.diskCache) return { count: 0, bytes: 0 };
    return await this.diskCache.stats();
  }

  async clearAllCache(notify = false): Promise<void> {
    const memCount = this.memory.size;
    this.memory.clear();
    let removed = 0;
    if (this.diskCache) removed = await this.diskCache.clear();
    if (notify) new Notice(`已清空 HEIC 缓存（内存 ${memCount} 项，磁盘 ${removed} 个文件）`);
  }

  /* ----------------------------- 解码 ----------------------------- */

  /** 串行队列：WASM 解码是同步阻塞的，避免一屏多张图同时解码把 UI 卡死 */
  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.decodeQueue.then(task, task);
    this.decodeQueue = run.then(
      () => undefined,
      () => undefined
    );
    return run;
  }

  private pickMime(hasAlpha: boolean): string {
    if (this.settings.format === "png") return "image/png";
    if (this.settings.format === "jpeg") return "image/jpeg";
    return hasAlpha ? "image/png" : "image/jpeg";
  }

  private async buildKey(file: TFile): Promise<string> {
    let mtime = file.stat?.mtime ?? 0;
    let size = file.stat?.size ?? 0;
    try {
      const stat = await this.app.vault.adapter.stat(file.path);
      if (stat) {
        mtime = stat.mtime;
        size = stat.size ?? size;
      }
    } catch {
      /* 用 TFile 上的信息兜底 */
    }
    const s = this.settings;
    return `${file.path}|${mtime}|${size}|${s.format}|${s.jpegQuality}|${s.maxEdge}`;
  }

  async resolveImage(file: TFile): Promise<ResolvedImage> {
    const key = await this.buildKey(file);

    const hit = this.memory.get(key);
    if (hit) {
      return {
        url: hit.url,
        width: hit.width,
        height: hit.height,
        bytes: hit.bytes,
        mime: hit.mime,
        cached: true,
      };
    }

    const running = this.inflight.get(key);
    if (running) return running;

    const promise = this.enqueue(() => this.decodeAndCache(file, key));
    this.inflight.set(key, promise);
    void promise
      .catch(() => undefined)
      .then(() => this.inflight.delete(key));

    return promise;
  }

  private async decodeAndCache(file: TFile, key: string): Promise<ResolvedImage> {
    const again = this.memory.get(key);
    if (again) {
      return {
        url: again.url,
        width: again.width,
        height: again.height,
        bytes: again.bytes,
        mime: again.mime,
        cached: true,
      };
    }

    const hash = hashString(key);
    const settings = this.settings;

    // ① 磁盘缓存命中
    if (settings.diskCache && this.diskCache) {
      const meta = await this.diskCache.readMeta(hash);
      if (meta) {
        const bytes = await this.diskCache.readEntry(hash, meta.ext);
        if (bytes) {
          const blob = new Blob([bytes], { type: meta.mime });
          const url = URL.createObjectURL(blob);
          const entry = {
            url,
            width: meta.width,
            height: meta.height,
            bytes: bytes.byteLength,
            mime: meta.mime,
          };
          this.memory.set(key, entry);
          return { ...entry, cached: true };
        }
      }
    }

    // ② 真正解码
    const buffer = await this.app.vault.readBinary(file);
    const raw = await decodeHeic(buffer, { maxEdge: settings.maxEdge });
    const mime = this.pickMime(raw.hasAlpha);
    const blob = await rawToBlob(raw, mime, settings.jpegQuality);
    const encoded = await blob.arrayBuffer();
    const url = URL.createObjectURL(blob);

    const entry = {
      url,
      width: raw.width,
      height: raw.height,
      bytes: encoded.byteLength,
      mime,
    };
    this.memory.set(key, entry);

    // ③ 落盘
    if (settings.diskCache && this.diskCache) {
      const ext = mime === "image/png" ? "png" : "jpg";
      const meta: DiskMeta = {
        width: raw.width,
        height: raw.height,
        mime,
        ext,
      };
      await this.diskCache.writeEntry(hash, encoded, meta);
      void this.pruneDiskCache();
    }

    return { ...entry, cached: false };
  }

  /* ---------------------------- 嵌入处理 ---------------------------- */

  private activeSourcePath(): string {
    return this.app.workspace.getActiveFile()?.path ?? "";
  }

  private isAlreadyHandled(el: HTMLElement): boolean {
    return el.dataset.heicHandled === "1";
  }

  private resolveFile(linkText: string, sourcePath: string): TFile | null {
    let link = linkText.trim();
    if (!link) return null;
    // 去掉 |尺寸 / #锚点 / ?查询串
    link = link.split("|")[0].split("#")[0].split("?")[0].trim();
    if (!link) return null;

    const direct = this.app.vault.getAbstractFileByPath(normalizePath(link));
    if (direct instanceof TFile) return direct;

    const dest = this.app.metadataCache.getFirstLinkpathDest(link, sourcePath);
    return dest instanceof TFile ? dest : null;
  }

  /**
   * 扫描一个容器，把 HEIC 的 <img> 或文件嵌入替换成解码后的真实图片。
   * 覆盖两种写法：![](a.heic) 与 ![[a.heic]]。
   */
  scanEmbeds(root: HTMLElement, sourcePath: string): void {
    if (!this.settings.renderEmbeds) return;

    const nodes: HTMLElement[] = [];
    if (root.instanceOf(HTMLImageElement)) nodes.push(root);
    if (root.classList?.contains("internal-embed")) nodes.push(root);
    root.querySelectorAll?.("img, .internal-embed").forEach((el) => nodes.push(el as HTMLElement));

    for (const node of nodes) {
      if (this.isAlreadyHandled(node)) continue;
      if (!node.isConnected) continue;

      if (node.instanceOf(HTMLImageElement)) {
        if (node.dataset.heicImg === "1") continue;
        const alt = node.getAttribute("alt") ?? "";
        const src = node.getAttribute("src") ?? node.getAttribute("data-src") ?? "";
        if (!isHeicPath(alt) && !isHeicPath(src) && !isHeicPath(node.dataset.src ?? "")) continue;
        void this.renderImageElement(node, alt || pathFromAppUrl(src) || "", sourcePath);
        continue;
      }

      const linkText =
        node.getAttribute("src") ?? node.getAttribute("data-src") ?? node.dataset.href ?? "";
      if (!isHeicPath(linkText)) continue;
      // 内部已经有 <img> 的，交给 <img> 分支处理，避免重复替换
      if (node.querySelector("img")) continue;
      void this.renderEmbedContainer(node, linkText, sourcePath);
    }
  }

  private async renderImageElement(
    img: HTMLElement,
    linkText: string,
    sourcePath: string
  ): Promise<void> {
    img.dataset.heicHandled = "1";
    const file = this.resolveFile(linkText, sourcePath);
    if (!file) {
      // 链接暂时解析不到（例如 sourcePath 还没就绪），撤掉标记让后续扫描重试
      delete img.dataset.heicHandled;
      return;
    }

    const size = parseEmbedSize(img.getAttribute("alt"));
    try {
      const result = await this.resolveImage(file);
      if (!img.isConnected) return;
      img.setAttribute("src", result.url);
      img.dataset.heicImg = "1";
      img.addClass("heic-embed-image");
      const width = size.width ?? (img.hasAttribute("width") ? Number(img.getAttribute("width")) : undefined);
      const height = size.height ?? (img.hasAttribute("height") ? Number(img.getAttribute("height")) : undefined);
      if (width) img.setAttribute("width", String(width));
      if (height) img.setAttribute("height", String(height));
      if (width || height) {
        setCss(img, {
          "--heic-embed-w": width ? `${width}px` : "auto",
          "--heic-embed-h": height ? `${height}px` : "auto",
        });
      }
    } catch (error) {
      this.renderError(img, error);
    }
  }

  private async renderEmbedContainer(
    container: HTMLElement,
    linkText: string,
    sourcePath: string
  ): Promise<void> {
    container.dataset.heicHandled = "1";
    const file = this.resolveFile(linkText, sourcePath);
    if (!file) {
      delete container.dataset.heicHandled;
      return;
    }

    container.addClass("heic-embed-container");
    const size = parseEmbedSize(
      container.getAttribute("alt") ?? container.getAttribute("src")
    );

    container.empty();
    container.createDiv({ cls: "heic-embed-placeholder", text: "HEIC 解码中…" });

    try {
      const result = await this.resolveImage(file);
      if (!container.isConnected) return;

      container.empty();
      container.addClass("is-loaded");
      container.addClass("media-embed");
      container.addClass("image-embed");

      const img = container.createEl("img", { cls: "heic-embed-image" });
      img.src = result.url;
      img.dataset.heicImg = "1";
      img.alt = file.name;
      img.draggable = false;

      if (size.width) {
        img.setAttribute("width", String(size.width));
      }
      if (size.height) {
        img.setAttribute("height", String(size.height));
      }

      // 保留「点击打开图片」的原生直觉
      img.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        const leaf = this.app.workspace.getLeaf(event.ctrlKey || event.metaKey ? "tab" : false);
        void leaf.openFile(file);
      });
    } catch (error) {
      container.empty();
      this.renderError(container, error);
    }
  }

  private renderError(target: HTMLElement, error: unknown): void {
    const message = error instanceof Error ? error.message : String(error);
    const box = createSpan();
    box.className = "heic-embed-error";
    box.createSpan({ text: "HEIC 预览失败：" });
    box.createSpan({ cls: "heic-embed-error-detail", text: message });

    // <img> 不能有子节点，直接把它替换成错误提示，避免留下裂图
    if (target.instanceOf(HTMLImageElement)) {
      target.removeAttribute("src");
      target.replaceWith(box);
      return;
    }
    target.empty();
    target.appendChild(box);
  }

  /* --------------------------- DOM 观察兜底 --------------------------- */

  private mountObserver(doc: Document): void {
    if (this.observers.has(doc)) return;
    const observer = new MutationObserver((records) => {
      for (const record of records) {
        if (record.type !== "childList") continue;
        record.addedNodes.forEach((node) => {
          if (!node.instanceOf(HTMLElement)) return;
          if (
            node.instanceOf(HTMLImageElement) ||
            node.classList.contains("internal-embed") ||
            node.classList.contains("markdown-preview-view") ||
            node.classList.contains("markdown-embed")
          ) {
            this.queueScan(node);
          }
          const nested = node.querySelectorAll?.(".internal-embed, img");
          nested?.forEach((el) => this.queueScan(el as HTMLElement));
        });
      }
    });
    if (doc.body) {
      observer.observe(doc.body, { childList: true, subtree: true });
      this.observers.set(doc, observer);
    }
  }

  private queueScan(el: HTMLElement): void {
    this.scanQueue.add(el);
    if (this.scanTimer !== null) return;
    this.scanTimer = window.setTimeout(() => {
      this.scanTimer = null;
      const batch = Array.from(this.scanQueue);
      this.scanQueue.clear();
      const sourcePath = this.activeSourcePath();
      for (const node of batch) {
        if (!node.isConnected) continue;
        this.scanEmbeds(node, sourcePath);
      }
    }, 60);
  }

  /* ---------------------------- 转 PNG ---------------------------- */

  async convertToPng(file: TFile): Promise<void> {
    const notice = new Notice(`正在转换 ${file.name}…`, 0);
    try {
      const buffer = await this.app.vault.readBinary(file);
      const png = await convertHeicToPng(buffer);
      const folder = file.parent?.path ?? "";
      const base = normalizePath(folder ? `${folder}/${file.basename}` : file.basename);

      let target = `${base}.png`;
      let index = 1;
      while (await this.app.vault.adapter.exists(target)) {
        target = `${base} ${index}.png`;
        index++;
      }

      const created = await this.app.vault.createBinary(normalizePath(target), png);
      notice.hide();
      new Notice(`已生成 ${created.name}（${formatBytes(png.byteLength)}）`);
    } catch (error) {
      notice.hide();
      new Notice(`转换失败：${error instanceof Error ? error.message : String(error)}`);
    }
  }
}

/* ------------------------------ 设置面板 ------------------------------ */

class HeicSettingTab extends PluginSettingTab {
  constructor(private readonly plugin: HeicPreviewPlugin) {
    super(plugin.app, plugin);
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();
    new Setting(containerEl).setName("HEIC 图片预览").setHeading();

    new Setting(containerEl)
      .setName("输出格式")
      .setDesc("自动模式：带透明通道输出 PNG，否则输出 JPEG（体积更小、速度更快）。")
      .addDropdown((dropdown) =>
        dropdown
          .addOption("auto", "自动")
          .addOption("png", "始终 PNG（无损）")
          .addOption("jpeg", "始终 JPEG")
          .setValue(this.plugin.settings.format)
          .onChange(async (value) => {
            this.plugin.settings.format = value as HeicSettings["format"];
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("JPEG 质量")
      .setDesc("仅在使用 JPEG 输出时生效。0.92 在观感与体积之间比较均衡。")
      .addSlider((slider) =>
        slider
          .setLimits(0.5, 1, 0.01)
          .setValue(this.plugin.settings.jpegQuality)
          .onChange(async (value) => {
            this.plugin.settings.jpegQuality = value;
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("最大边长")
      .setDesc("超过该边长会等比缩小后再渲染，可显著降低大图的内存占用。选「不限制」保留原分辨率。")
      .addDropdown((dropdown) =>
        dropdown
          .addOption("0", "不限制（原图）")
          .addOption("4096", "4096 px")
          .addOption("2560", "2560 px")
          .addOption("1920", "1920 px")
          .addOption("1280", "1280 px")
          .setValue(String(this.plugin.settings.maxEdge))
          .onChange(async (value) => {
            this.plugin.settings.maxEdge = Number.parseInt(value, 10) || 0;
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("接管笔记内嵌图片")
      .setDesc("开启后，![[照片.heic]] 与 ![](照片.heic) 会直接显示为图片，并支持 |300 这样的尺寸语法。")
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.renderEmbeds).onChange(async (value) => {
          this.plugin.settings.renderEmbeds = value;
          await this.plugin.saveSettings();
          if (value) this.plugin.scanEmbeds(activeDocument.body, "");
        })
      );

    new Setting(containerEl)
      .setName("显示信息角标")
      .setDesc("在预览视图右下角显示尺寸、体积与输出格式。")
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.showBadge).onChange(async (value) => {
          this.plugin.settings.showBadge = value;
          await this.plugin.saveSettings();
        })
      );

    new Setting(containerEl)
      .setName("启用磁盘缓存")
      .setDesc("把解码结果缓存在插件目录，重启 Obsidian 后依然秒开。")
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.diskCache).onChange(async (value) => {
          this.plugin.settings.diskCache = value;
          await this.plugin.saveSettings();
        })
      );

    new Setting(containerEl)
      .setName("磁盘缓存上限")
      .setDesc("单位 MB，超出后按最近使用时间清理旧文件。")
      .addText((text) =>
        text
          .setPlaceholder("512")
          .setValue(String(this.plugin.settings.diskCacheLimitMB))
          .onChange(async (value) => {
            const parsed = Number.parseInt(value, 10);
            if (!Number.isFinite(parsed) || parsed < 64) return;
            this.plugin.settings.diskCacheLimitMB = parsed;
            await this.plugin.saveSettings();
          })
      );

    const actions = new Setting(containerEl).setName("缓存").setDesc("清理后首次打开会重新解码。");
    actions.addButton((button) =>
      button.setButtonText("清空缓存").onClick(async () => {
        await this.plugin.clearAllCache(true);
        void this.refreshStats(actions);
      })
    );
    void this.refreshStats(actions);
  }

  private async refreshStats(setting: Setting): Promise<void> {
    const stats = await this.plugin.getCacheStats();
    setting.setDesc(
      `磁盘缓存：${formatBytes(stats.bytes)} / ${stats.count} 个文件。清理后首次打开会重新解码。`
    );
  }
}
