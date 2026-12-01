import { DataAdapter, normalizePath } from "obsidian";

/** cyrb53 —— 快速字符串散列，用于生成缓存文件名 */
export function hashString(input: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (h2 >>> 0).toString(16).padStart(8, "0") + (h1 >>> 0).toString(16).padStart(8, "0");
}

export interface MemoryEntry {
  url: string;
  width: number;
  height: number;
  bytes: number;
  mime: string;
}

/**
 * 内存级 LRU：保存 objectURL，命中时零解码直接渲染。
 * 新图片进来时按总字节数淘汰，并主动 revoke 掉旧 URL，防止内存泄漏。
 */
export class MemoryCache {
  private map = new Map<string, MemoryEntry>();
  private bytes = 0;

  constructor(private limitBytes: number) {}

  get(key: string): MemoryEntry | undefined {
    const entry = this.map.get(key);
    if (!entry) return undefined;
    // 触碰一次，移到队尾（最新）
    this.map.delete(key);
    this.map.set(key, entry);
    return entry;
  }

  set(key: string, entry: MemoryEntry): void {
    const existing = this.map.get(key);
    if (existing) {
      this.bytes -= existing.bytes;
      URL.revokeObjectURL(existing.url);
      this.map.delete(key);
    }
    this.map.set(key, entry);
    this.bytes += entry.bytes;

    // 至少保留 3 张，避免单张超大图把缓存直接清空导致来回抖动
    while (this.bytes > this.limitBytes && this.map.size > 3) {
      const oldestKey = this.map.keys().next().value;
      if (oldestKey === undefined) break;
      const oldest = this.map.get(oldestKey);
      if (oldest) {
        this.bytes -= oldest.bytes;
        URL.revokeObjectURL(oldest.url);
      }
      this.map.delete(oldestKey);
    }
  }

  clear(): void {
    for (const entry of this.map.values()) {
      URL.revokeObjectURL(entry.url);
    }
    this.map.clear();
    this.bytes = 0;
  }

  get size(): number {
    return this.map.size;
  }

  get usedBytes(): number {
    return this.bytes;
  }
}

export interface DiskMeta {
  width: number;
  height: number;
  mime: string;
  ext: string;
}

/**
 * 磁盘缓存：解码后的 PNG/JPEG 落在插件目录 cache/ 下，旁边放一个 .json 记录尺寸，
 * 这样重启 Obsidian 后仍然可以「只读文件、不再跑 WASM」直接显示。
 */
export class DiskCache {
  constructor(
    private adapter: DataAdapter,
    private dir: string,
    private limitBytes: number
  ) {}

  private async ensureDir(): Promise<void> {
    try {
      if (!(await this.adapter.exists(this.dir))) {
        await this.adapter.mkdir(this.dir);
      }
    } catch {
      /* ignore */
    }
  }

  private pathOf(fileName: string): string {
    return normalizePath(`${this.dir}/${fileName}`);
  }

  async readMeta(hash: string): Promise<DiskMeta | null> {
    try {
      const path = this.pathOf(`${hash}.json`);
      if (!(await this.adapter.exists(path))) return null;
      const text = await this.adapter.read(path);
      const parsed = JSON.parse(text) as DiskMeta;
      if (!parsed || !parsed.width || !parsed.height || !parsed.ext) return null;
      return parsed;
    } catch {
      return null;
    }
  }

  async readEntry(hash: string, ext: string): Promise<ArrayBuffer | null> {
    try {
      const path = this.pathOf(`${hash}.${ext}`);
      if (!(await this.adapter.exists(path))) return null;
      return await this.adapter.readBinary(path);
    } catch {
      return null;
    }
  }

  async writeEntry(hash: string, data: ArrayBuffer, meta: DiskMeta): Promise<void> {
    try {
      await this.ensureDir();
      await this.adapter.writeBinary(this.pathOf(`${hash}.${meta.ext}`), data);
      await this.adapter.write(this.pathOf(`${hash}.json`), JSON.stringify(meta));
    } catch {
      /* 缓存写失败不应影响预览 */
    }
  }

  async clear(): Promise<number> {
    try {
      if (!(await this.adapter.exists(this.dir))) return 0;
      const files = await this.adapter.list(this.dir);
      let removed = 0;
      for (const file of files.files) {
        try {
          await this.adapter.remove(file);
          removed++;
        } catch {
          /* ignore */
        }
      }
      return removed;
    } catch {
      return 0;
    }
  }

  /** 按 mtime 从旧到新删除，直到总量低于上限（图片与同名 .json 成对删除） */
  async prune(): Promise<void> {
    try {
      if (!(await this.adapter.exists(this.dir))) return;
      const listing = await this.adapter.list(this.dir);

      interface Group {
        base: string;
        files: { path: string; size: number }[];
        mtime: number;
        total: number;
      }

      const groups = new Map<string, Group>();
      for (const file of listing.files) {
        try {
          const stat = await this.adapter.stat(file);
          if (!stat) continue;
          const base = file.replace(/\.(png|jpg|jpeg|json)$/i, "");
          const group =
            groups.get(base) ?? { base, files: [], mtime: stat.mtime, total: 0 };
          group.files.push({ path: file, size: stat.size ?? 0 });
          group.total += stat.size ?? 0;
          group.mtime = Math.min(group.mtime, stat.mtime);
          groups.set(base, group);
        } catch {
          /* ignore */
        }
      }

      let total = 0;
      for (const group of groups.values()) total += group.total;
      if (total <= this.limitBytes) return;

      const ordered = Array.from(groups.values()).sort((a, b) => a.mtime - b.mtime);
      for (const group of ordered) {
        if (total <= this.limitBytes) break;
        for (const entry of group.files) {
          try {
            await this.adapter.remove(entry.path);
            total -= entry.size;
          } catch {
            /* ignore */
          }
        }
      }
    } catch {
      /* ignore */
    }
  }

  async stats(): Promise<{ count: number; bytes: number }> {
    try {
      if (!(await this.adapter.exists(this.dir))) return { count: 0, bytes: 0 };
      const listing = await this.adapter.list(this.dir);
      let bytes = 0;
      let count = 0;
      for (const file of listing.files) {
        if (file.endsWith(".json")) continue;
        count++;
        try {
          const stat = await this.adapter.stat(file);
          bytes += stat?.size ?? 0;
        } catch {
          /* ignore */
        }
      }
      return { count, bytes };
    } catch {
      return { count: 0, bytes: 0 };
    }
  }
}
