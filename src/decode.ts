import libheif from "libheif-js/wasm-bundle";

export interface RawImage {
  width: number;
  height: number;
  /** RGBA，长度 = width * height * 4 */
  data: Uint8ClampedArray;
  hasAlpha: boolean;
}

export class HeicDecodeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "HeicDecodeError";
  }
}

/** 浏览器 canvas 单边上限，超出直接拒绝，避免 OOM */
const MAX_DIMENSION_GUARD = 32767;

type DecoderInstance = InstanceType<typeof libheif.HeifDecoder>;
type HeifImageHandle = ReturnType<DecoderInstance["decode"]>[number];
type HeifPixels = Parameters<HeifImageHandle["display"]>[0];

/**
 * 不同 TS 版本的 lib.dom 对 ImageData 的 ArrayBuffer 视图类型要求不一致，
 * 这里统一收敛一次，避免类型体操污染业务代码。
 */
function toImageData(raw: RawImage): ImageData {
  const pixels = raw.data as unknown as Uint8ClampedArray<ArrayBuffer>;
  return new ImageData(pixels, raw.width, raw.height);
}

function createDecoder(): DecoderInstance {
  const ctor: unknown = libheif.HeifDecoder;
  if (typeof ctor !== "function") {
    throw new HeicDecodeError("libheif 解码器未能初始化（WASM 加载失败）");
  }
  return new (ctor as new () => DecoderInstance)();
}

/**
 * 在一个 HEIF 容器里选出「主图」：
 * 优先 is_primary()，否则退化为面积最大的一张（部分容器会带缩略图 / 深度图）。
 */
function pickPrimary(images: HeifImageHandle[]): HeifImageHandle {
  for (const image of images) {
    if (typeof image.is_primary === "function" && image.is_primary()) return image;
  }

  let best = images[0];
  let bestArea = best.get_width() * best.get_height();
  for (const image of images) {
    const area = image.get_width() * image.get_height();
    if (area > bestArea) {
      best = image;
      bestArea = area;
    }
  }
  return best;
}

/**
 * 把 HEIC/HEIF 二进制解码成 RGBA 像素。纯计算，不依赖 canvas（无缩放时）。
 */
export async function decodeHeicToRaw(buffer: ArrayBuffer): Promise<RawImage> {
  let images: HeifImageHandle[];
  try {
    images = createDecoder().decode(new Uint8Array(buffer));
  } catch (error) {
    if (error instanceof HeicDecodeError) throw error;
    throw new HeicDecodeError(
      `HEIC 解析失败：${error instanceof Error ? error.message : String(error)}`
    );
  }

  if (!images || images.length === 0) {
    throw new HeicDecodeError("文件中没有可解码的图像（可能是不受支持的 HEIF 变体）");
  }

  const image = pickPrimary(images);
  const width = image.get_width();
  const height = image.get_height();

  if (!width || !height) {
    throw new HeicDecodeError("图像尺寸异常（0×0）");
  }
  if (width > MAX_DIMENSION_GUARD || height > MAX_DIMENSION_GUARD) {
    throw new HeicDecodeError(`图像过大（${width}×${height}），超出可渲染上限`);
  }

  let hasAlpha = false;
  if (typeof image.has_alpha_channel === "function") {
    try {
      hasAlpha = image.has_alpha_channel();
    } catch {
      /* 老版本没有该能力时按不透明处理 */
    }
  }

  const pixels: HeifPixels = {
    data: new Uint8ClampedArray(width * height * 4),
    width,
    height,
  };

  await new Promise<void>((resolve, reject) => {
    let settled = false;
    try {
      image.display(pixels, (result) => {
        if (settled) return;
        settled = true;
        if (result && result.data) resolve();
        else reject(new HeicDecodeError("HEIC 像素导出失败"));
      });
    } catch (error) {
      if (!settled) {
        settled = true;
        reject(
          new HeicDecodeError(
            `HEIC 解码异常：${error instanceof Error ? error.message : String(error)}`
          )
        );
      }
    }
  });

  // 释放 WASM 侧内存，避免连续预览大量图片时堆积
  for (const item of images) {
    try {
      item.free?.();
    } catch {
      /* ignore */
    }
  }

  return { width, height, data: pixels.data, hasAlpha };
}

/** 用 canvas 做一次高质量降采样（仅在设置了最大边长时调用） */
function downscaleRaw(raw: RawImage, maxEdge: number): RawImage {
  const longest = Math.max(raw.width, raw.height);
  if (maxEdge <= 0 || longest <= maxEdge) return raw;

  const ratio = maxEdge / longest;
  const targetW = Math.max(1, Math.round(raw.width * ratio));
  const targetH = Math.max(1, Math.round(raw.height * ratio));

  const source = createEl("canvas");
  source.width = raw.width;
  source.height = raw.height;
  const sourceCtx = source.getContext("2d");
  if (!sourceCtx) return raw;
  sourceCtx.putImageData(toImageData(raw), 0, 0);

  const target = createEl("canvas");
  target.width = targetW;
  target.height = targetH;
  const targetCtx = target.getContext("2d");
  if (!targetCtx) return raw;
  targetCtx.imageSmoothingEnabled = true;
  targetCtx.imageSmoothingQuality = "high";
  targetCtx.drawImage(source, 0, 0, targetW, targetH);

  const scaled = targetCtx.getImageData(0, 0, targetW, targetH);
  return {
    width: targetW,
    height: targetH,
    data: scaled.data,
    hasAlpha: raw.hasAlpha,
  };
}

export async function decodeHeic(
  buffer: ArrayBuffer,
  options: { maxEdge?: number } = {}
): Promise<RawImage> {
  const raw = await decodeHeicToRaw(buffer);
  return downscaleRaw(raw, options.maxEdge ?? 0);
}

/** RGBA -> Blob（png / jpeg） */
export function rawToBlob(raw: RawImage, type: string, quality = 0.92): Promise<Blob> {
  const canvas = createEl("canvas");
  canvas.width = raw.width;
  canvas.height = raw.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    return Promise.reject(new HeicDecodeError("无法创建 2D 画布上下文"));
  }
  ctx.putImageData(toImageData(raw), 0, 0);

  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob) resolve(blob);
        else reject(new HeicDecodeError("图像编码失败"));
      },
      type,
      type === "image/png" ? undefined : quality
    );
  });
}

/** 供命令使用：HEIC -> PNG 二进制 */
export async function convertHeicToPng(buffer: ArrayBuffer, maxEdge = 0): Promise<ArrayBuffer> {
  const raw = await decodeHeic(buffer, { maxEdge });
  const blob = await rawToBlob(raw, "image/png");
  return await blob.arrayBuffer();
}
