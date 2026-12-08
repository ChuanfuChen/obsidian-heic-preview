import type { TFile } from "obsidian";

export type OutputFormat = "auto" | "png" | "jpeg";

export interface HeicSettings {
  /** JPEG 输出质量 0.5 - 1.0（PNG 时无效） */
  jpegQuality: number;
  /** 最长边限制，0 表示保持原始分辨率 */
  maxEdge: number;
  /** auto：有透明通道输出 PNG，否则输出 JPEG */
  format: OutputFormat;
  /** 是否接管 ![[x.heic]] / ![](x.heic) 嵌入 */
  renderEmbeds: boolean;
  /** 是否启用磁盘缓存 */
  diskCache: boolean;
  /** 磁盘缓存上限（MB） */
  diskCacheLimitMB: number;
  /** 是否显示右下角信息角标 */
  showBadge: boolean;
}

export const DEFAULT_SETTINGS: HeicSettings = {
  jpegQuality: 0.92,
  maxEdge: 0,
  format: "auto",
  renderEmbeds: true,
  diskCache: true,
  diskCacheLimitMB: 512,
  showBadge: true,
};

export interface ResolvedImage {
  url: string;
  width: number;
  height: number;
  bytes: number;
  /** 是否命中缓存（内存或磁盘） */
  cached: boolean;
  /** 实际生成的 MIME，用于角标展示 */
  mime: string;
}

export interface ImageResolver {
  resolveImage(file: TFile): Promise<ResolvedImage>;
  getSettings(): HeicSettings;
}
