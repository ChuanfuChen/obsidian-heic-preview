import { FileView, TFile, WorkspaceLeaf } from "obsidian";
import type { ImageResolver, ResolvedImage } from "./types";
import { setCss } from "./dom";

export const VIEW_TYPE_HEIC = "heic-preview-view";

const MIN_SCALE = 0.02;
const MAX_SCALE = 40;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function formatBytes(bytes: number): string {
  if (!bytes) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  const index = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  const value = bytes / Math.pow(1024, index);
  return `${value >= 10 || index === 0 ? Math.round(value) : value.toFixed(1)} ${units[index]}`;
}

/**
 * 一个自绘的图片视图：把 HEIC 解码成 blob URL 后以 <img> 呈现，
 * 并补上原生图片视图的核心交互——滚轮缩放、拖拽平移、双击切换 1:1 / 适应窗口。
 */
export class HeicImageView extends FileView {
  private stage!: HTMLElement;
  private img!: HTMLImageElement;
  private loader!: HTMLElement;
  private errorEl!: HTMLElement;
  private badge!: HTMLElement;
  private resizeObserver: ResizeObserver | null = null;
  private loadToken = 0;

  private scale = 1;
  private tx = 0;
  private ty = 0;
  private naturalWidth = 0;
  private naturalHeight = 0;
  private fitted = true;
  private dragging: { pointerId: number; startX: number; startY: number; originX: number; originY: number } | null = null;

  constructor(
    leaf: WorkspaceLeaf,
    private readonly resolver: ImageResolver
  ) {
    super(leaf);
  }

  getViewType(): string {
    return VIEW_TYPE_HEIC;
  }

  getIcon(): string {
    return "image";
  }

  getDisplayText(): string {
    return this.file?.name ?? "HEIC Image";
  }

  canAcceptExtension(extension: string): boolean {
    return extension === "heic" || extension === "heif" || extension === "hif";
  }

  async onOpen(): Promise<void> {
    const root = this.contentEl;
    root.empty();
    root.addClass("heic-preview-view");

    this.stage = root.createDiv({ cls: "heic-preview-stage" });
    this.stage.tabIndex = 0;

    this.img = this.stage.createEl("img", { cls: "heic-preview-target" });
    this.img.draggable = false;
    this.img.alt = "";

    this.loader = root.createDiv({ cls: "heic-preview-loader" });
    this.loader.createDiv({ cls: "heic-spinner" });
    this.loader.createDiv({ cls: "heic-loader-text", text: "正在解码 HEIC…" });

    this.errorEl = root.createDiv({ cls: "heic-preview-error" });
    this.errorEl.hide();

    this.badge = root.createDiv({ cls: "heic-preview-badge" });
    this.badge.hide();

    this.registerDomEvent(this.stage, "wheel", this.onWheel, { passive: false });
    this.registerDomEvent(this.stage, "pointerdown", this.onPointerDown);
    this.registerDomEvent(this.stage, "pointermove", this.onPointerMove);
    this.registerDomEvent(this.stage, "pointerup", this.onPointerUp);
    this.registerDomEvent(this.stage, "pointercancel", this.onPointerUp);
    this.registerDomEvent(this.stage, "dblclick", this.onDoubleClick);
    this.registerDomEvent(this.stage, "keydown", this.onKeyDown);

    if (typeof ResizeObserver !== "undefined") {
      this.resizeObserver = new ResizeObserver(() => {
        if (this.fitted && this.naturalWidth > 0) this.fitToWindow(false);
      });
      this.resizeObserver.observe(this.stage);
    }
  }

  async onLoadFile(file: TFile): Promise<void> {
    const token = ++this.loadToken;
    this.reset();

    const settings = this.resolver.getSettings();
    if (settings.showBadge) {
      this.badge.setText("HEIC");
      this.badge.show();
    } else {
      this.badge.hide();
    }

    try {
      const result: ResolvedImage = await this.resolver.resolveImage(file);
      if (token !== this.loadToken) return;

      this.naturalWidth = result.width;
      this.naturalHeight = result.height;
      this.img.src = result.url;
      this.img.width = result.width;
      this.img.height = result.height;
      this.img.addClass("is-loaded");
      this.loader.hide();
      this.errorEl.hide();

      if (settings.showBadge) {
        const kind = result.mime === "image/png" ? "PNG" : "JPEG";
        this.badge.setText(
          `${result.width} × ${result.height} · ${formatBytes(result.bytes)} · HEIC → ${kind}`
        );
        this.badge.show();
      }

      // 等一帧，确保 stage 已经有正确尺寸
      window.requestAnimationFrame(() => {
        if (token !== this.loadToken) return;
        this.fitted = true;
        this.fitToWindow(false);
      });
    } catch (error) {
      if (token !== this.loadToken) return;
      this.loader.hide();
      this.img.removeClass("is-loaded");
      this.errorEl.empty();
      this.errorEl.createDiv({ cls: "heic-error-title", text: "无法预览这个 HEIC 文件" });
      this.errorEl.createDiv({
        cls: "heic-error-detail",
        text: error instanceof Error ? error.message : String(error),
      });
      this.errorEl.show();
    }
  }

  async onUnloadFile(_file: TFile): Promise<void> {
    this.reset();
  }

  async onClose(): Promise<void> {
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.contentEl.empty();
  }

  private reset(): void {
    this.scale = 1;
    this.tx = 0;
    this.ty = 0;
    this.naturalWidth = 0;
    this.naturalHeight = 0;
    this.fitted = true;
    this.dragging = null;
    this.img.removeAttribute("src");
    this.img.removeClass("is-loaded");
    setCss(this.img, { "--heic-tx": "0px", "--heic-ty": "0px", "--heic-scale": "1" });
    this.loader.show();
    this.errorEl.hide();
    this.badge.hide();
  }

  /* ------------------------------- 变换 ------------------------------- */

  private applyTransform(animate = false): void {
    this.img.toggleClass("is-animated", animate);
    setCss(this.img, {
      "--heic-tx": `${this.tx}px`,
      "--heic-ty": `${this.ty}px`,
      "--heic-scale": String(this.scale),
    });
  }

  private get stageSize(): { width: number; height: number } {
    return {
      width: this.stage.clientWidth,
      height: this.stage.clientHeight,
    };
  }

  private fitToWindow(animate = true, retry = true): void {
    const { width, height } = this.stageSize;
    if (!width || !height || !this.naturalWidth || !this.naturalHeight) {
      // 布局尚未完成（例如视图刚插入 DOM），下一帧再试一次
      if (retry) {
        window.requestAnimationFrame(() => this.fitToWindow(animate, false));
      }
      return;
    }

    const fitScale = Math.min(width / this.naturalWidth, height / this.naturalHeight, 1);
    this.scale = fitScale;
    this.tx = (width - this.naturalWidth * fitScale) / 2;
    this.ty = (height - this.naturalHeight * fitScale) / 2;
    this.fitted = true;
    this.applyTransform(animate);
  }

  private zoomAt(clientX: number, clientY: number, factor: number): void {
    const rect = this.stage.getBoundingClientRect();
    const px = clientX - rect.left;
    const py = clientY - rect.top;

    const nextScale = clamp(this.scale * factor, MIN_SCALE, MAX_SCALE);
    if (nextScale === this.scale) return;

    // 以光标为锚点缩放：光标下的图面坐标保持不动
    this.tx = px - (px - this.tx) * (nextScale / this.scale);
    this.ty = py - (py - this.ty) * (nextScale / this.scale);
    this.scale = nextScale;
    this.fitted = false;
    this.applyTransform(false);
  }

  private onWheel = (event: WheelEvent): void => {
    if (!this.img.hasClass("is-loaded")) return;
    event.preventDefault();

    // 触控板捏合会带 ctrlKey，步长需要更细
    const unit = event.ctrlKey ? 0.01 : 0.0015;
    const delta = clamp(event.deltaY, -120, 120);
    const factor = Math.exp(-delta * unit);
    this.zoomAt(event.clientX, event.clientY, factor);
  };

  private onPointerDown = (event: PointerEvent): void => {
    if (event.button !== 0 || !this.img.hasClass("is-loaded")) return;
    this.stage.focus();
    const rect = this.stage.getBoundingClientRect();
    // 记录的是相对 stage 的坐标，避免拖动时受滚动影响
    this.dragging = {
      pointerId: event.pointerId,
      startX: event.clientX - rect.left,
      startY: event.clientY - rect.top,
      originX: this.tx,
      originY: this.ty,
    };
    this.stage.setPointerCapture?.(event.pointerId);
    this.stage.addClass("is-dragging");
  };

  private onPointerMove = (event: PointerEvent): void => {
    if (!this.dragging || this.dragging.pointerId !== event.pointerId) return;
    const rect = this.stage.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;
    this.tx = this.dragging.originX + (x - this.dragging.startX);
    this.ty = this.dragging.originY + (y - this.dragging.startY);
    this.fitted = false;
    this.applyTransform(false);
  };

  private onPointerUp = (event: PointerEvent): void => {
    if (!this.dragging || this.dragging.pointerId !== event.pointerId) return;
    this.dragging = null;
    this.stage.removeClass("is-dragging");
    this.stage.releasePointerCapture?.(event.pointerId);
  };

  private onDoubleClick = (event: MouseEvent): void => {
    if (!this.img.hasClass("is-loaded")) return;
    const atNativeSize = Math.abs(this.scale - 1) < 0.001;
    if (atNativeSize || this.fitted) {
      const rect = this.stage.getBoundingClientRect();
      const px = event.clientX - rect.left;
      const py = event.clientY - rect.top;
      this.tx = px - (px - this.tx) * (1 / this.scale);
      this.ty = py - (py - this.ty) * (1 / this.scale);
      this.scale = 1;
      this.fitted = false;
      this.applyTransform(true);
    } else {
      this.fitToWindow(true);
    }
  };

  private onKeyDown = (event: KeyboardEvent): void => {
    if (!this.img.hasClass("is-loaded")) return;
    const rect = this.stage.getBoundingClientRect();
    const centerX = rect.left + rect.width / 2;
    const centerY = rect.top + rect.height / 2;

    switch (event.key) {
      case "+":
      case "=":
        this.zoomAt(centerX, centerY, 1.25);
        event.preventDefault();
        break;
      case "-":
        this.zoomAt(centerX, centerY, 0.8);
        event.preventDefault();
        break;
      case "0":
        this.fitToWindow(true);
        event.preventDefault();
        break;
      case "1":
        this.scale = 1;
        this.fitted = false;
        this.tx = (rect.width - this.naturalWidth) / 2;
        this.ty = (rect.height - this.naturalHeight) / 2;
        this.applyTransform(true);
        event.preventDefault();
        break;
      default:
        break;
    }
  };
}
