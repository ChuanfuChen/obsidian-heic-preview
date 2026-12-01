/* 一个最小可用的 Obsidian API 影子实现，用于在真实 Chromium 里跑插件的端到端测试 */
(function () {
  /* ---------------- Obsidian 的 DOM 扩展 ---------------- */
  const proto = Element.prototype;
  // 与 Obsidian 1.x 一致：只接受 CSS 自定义属性（--name）
  proto.setCssProps = function (props) {
    for (const key in props) this.style.setProperty(key, props[key]);
  };
  proto.setCssStyles = function (props) {
    this.setCssProps(props);
  };
  proto.empty = function () {
    while (this.firstChild) this.removeChild(this.firstChild);
    return this;
  };
  proto.createEl = function (tag, opts) {
    opts = opts || {};
    const el = document.createElement(tag);
    if (opts.cls) el.className = Array.isArray(opts.cls) ? opts.cls.join(" ") : opts.cls;
    if (opts.text !== undefined) el.textContent = opts.text;
    if (opts.attr) for (const k in opts.attr) el.setAttribute(k, opts.attr[k]);
    this.appendChild(el);
    return el;
  };
  proto.createDiv = function (opts) {
    return this.createEl("div", opts);
  };
  proto.createSpan = function (opts) {
    return this.createEl("span", opts);
  };
  proto.setText = function (t) {
    this.textContent = t;
    return this;
  };
  proto.addClass = function () {
    for (let i = 0; i < arguments.length; i++) this.classList.add(arguments[i]);
    return this;
  };
  proto.removeClass = function () {
    for (let i = 0; i < arguments.length; i++) this.classList.remove(arguments[i]);
    return this;
  };
  proto.toggleClass = function (cls, on) {
    this.classList.toggle(cls, on);
    return this;
  };
  proto.hasClass = function (cls) {
    return this.classList.contains(cls);
  };
  proto.hide = function () {
    this.style.display = "none";
    return this;
  };
  proto.show = function () {
    this.style.display = "";
    return this;
  };

  proto.detach = function () {
    this.remove();
  };

  // Obsidian 在 Node 上提供跨窗口安全的 instanceOf
  Node.prototype.instanceOf = function (ctor) {
    return this instanceof ctor;
  };

  /* ---------------- 全局 DOM 辅助函数（Obsidian 1.1+） ---------------- */
  window.activeDocument = document;
  window.activeWindow = window;
  window.createEl = function (tag, opts) {
    opts = opts || {};
    const el = document.createElement(tag);
    if (opts.cls) el.className = Array.isArray(opts.cls) ? opts.cls.join(" ") : opts.cls;
    if (opts.text !== undefined) el.textContent = opts.text;
    if (opts.attr) for (const k in opts.attr) el.setAttribute(k, opts.attr[k]);
    return el;
  };
  window.createDiv = function (opts) {
    return window.createEl("div", opts);
  };
  window.createSpan = function (opts) {
    return window.createEl("span", opts);
  };

  /* ---------------- 虚拟文件系统 ---------------- */
  let clock = 1700000000000;

  function normalize(path) {
    return String(path).replace(/^\.\//, "").replace(/\/+/g, "/").replace(/\/$/, "");
  }

  function createVault() {
    const files = new Map(); // path -> Uint8Array
    const dirs = new Set([""]);

    const parentOf = (p) => {
      const idx = p.lastIndexOf("/");
      return idx <= 0 ? "" : p.slice(0, idx);
    };

    function ensureDir(p) {
      if (!p) return;
      const parts = p.split("/");
      let cur = "";
      for (const part of parts) {
        cur = cur ? cur + "/" + part : part;
        dirs.add(cur);
      }
    }

    const adapter = {
      async exists(path) {
        const p = normalize(path);
        if (files.has(p) || dirs.has(p)) return true;
        return false;
      },
      async mkdir(path) {
        ensureDir(normalize(path));
      },
      async readBinary(path) {
        const data = files.get(normalize(path));
        if (!data) throw new Error("ENOENT " + path);
        return data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);
      },
      async writeBinary(path, data) {
        const p = normalize(path);
        ensureDir(parentOf(p));
        const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
        files.set(p, bytes);
      },
      async read(path) {
        const data = files.get(normalize(path));
        if (!data) throw new Error("ENOENT " + path);
        return new TextDecoder().decode(data);
      },
      async write(path, text) {
        const p = normalize(path);
        ensureDir(parentOf(p));
        files.set(p, new TextEncoder().encode(text));
      },
      async stat(path) {
        const p = normalize(path);
        if (files.has(p)) {
          return { type: "file", size: files.get(p).byteLength, mtime: clock, ctime: clock };
        }
        if (dirs.has(p)) return { type: "folder", size: 0, mtime: clock, ctime: clock };
        return null;
      },
      async list(path) {
        const p = normalize(path);
        const out = { files: [], folders: [] };
        for (const key of files.keys()) {
          if (parentOf(key) === p) out.files.push(key);
        }
        for (const key of dirs) {
          if (key && parentOf(key) === p) out.folders.push(key);
        }
        return out;
      },
      async remove(path) {
        const p = normalize(path);
        files.delete(p);
      },
    };

    const vault = {
      adapter,
      getName: () => "test-vault",
      getAbstractFileByPath(path) {
        const p = normalize(path);
        return files.has(p) ? new TFile(p) : null;
      },
      async readBinary(file) {
        return adapter.readBinary(file.path);
      },
      async createBinary(path, data) {
        await adapter.writeBinary(path, data);
        clock += 1000;
        const f = new TFile(path);
        f.stat.size = data.byteLength;
        f.stat.mtime = clock;
        return f;
      },
      getFiles() {
        return Array.from(files.keys()).map((p) => new TFile(p));
      },
    };

    const metadataCache = {
      getFirstLinkpathDest(link, _source) {
        const target = normalize(link);
        if (files.has(target)) return new TFile(target);
        for (const key of files.keys()) {
          const name = key.split("/").pop();
          if (name === target || name.replace(/\.[^.]+$/, "") === target) return new TFile(key);
        }
        return null;
      },
    };

    const opened = [];
    const workspace = {
      containerEl: document.body,
      onLayoutReady(cb) {
        cb();
      },
      on(_name, _cb) {
        return { name: _name };
      },
      getActiveFile() {
        return null;
      },
      getLeaf() {
        return {
          async openFile(file) {
            opened.push(file.path);
          },
          view: null,
        };
      },
    };

    const app = {
      vault,
      metadataCache,
      workspace,
      manifest: null,
      __opened: opened,
      __seed(path, bytes) {
        const p = normalize(path);
        ensureDir(parentOf(p));
        files.set(p, bytes);
        const f = new TFile(p);
        f.stat.size = bytes.byteLength;
        clock += 1000;
        f.stat.mtime = clock;
        return f;
      },
      __read(path) {
        return files.get(normalize(path)) || null;
      },
      __files() {
        return Array.from(files.keys());
      },
    };

    return app;
  }

  /* ---------------- Obsidian 类 ---------------- */
  class TFile {
    constructor(path) {
      const app = null;
      this.path = normalize(path);
      this.name = this.path.split("/").pop();
      this.basename = this.name.replace(/\.[^.]+$/, "");
      this.extension = (this.name.split(".").pop() || "").toLowerCase();
      this.parent = { path: this.path.includes("/") ? this.path.slice(0, this.path.lastIndexOf("/")) : "" };
      this.stat = { mtime: 0, ctime: 0, size: 0 };
    }
  }

  class Component {
    constructor() {
      this._refs = [];
    }
    register(cb) {
      this._refs.push(cb);
      return cb;
    }
    registerEvent(ref) {
      return ref;
    }
    registerDomEvent(el, type, cb, opts) {
      el.addEventListener(type, cb, opts);
      return cb;
    }
  }

  class ItemView extends Component {
    constructor(leaf) {
      super();
      this.leaf = leaf;
      this.containerEl = document.createElement("div");
      this.contentEl = document.createElement("div");
      this.containerEl.appendChild(this.contentEl);
      this.containerEl.classList.add("view-content");
    }
  }

  class FileView extends ItemView {
    constructor(leaf) {
      super(leaf);
      this.file = null;
      this.allowNoFile = false;
    }
  }

  class Plugin extends Component {
    constructor(app, manifest) {
      super();
      this.app = app;
      this.manifest = manifest;
      this._data = null;
      this._views = {};
      this._extensions = {};
      this._commands = [];
      this._postProcessors = [];
    }
    async loadData() {
      return this._data;
    }
    async saveData(data) {
      this._data = data;
    }
    addCommand(cmd) {
      this._commands.push(cmd);
      return cmd;
    }
    registerView(type, factory) {
      this._views[type] = factory;
    }
    registerExtensions(exts, viewType) {
      for (const ext of exts) this._extensions[ext] = viewType;
    }
    registerMarkdownPostProcessor(fn) {
      this._postProcessors.push(fn);
    }
    addSettingTab(tab) {
      this.settingTab = tab;
    }
  }

  class PluginSettingTab {
    constructor(app, plugin) {
      this.app = app;
      this.plugin = plugin;
      this.containerEl = document.createElement("div");
    }
  }

  class Notice {
    constructor(message, timeout) {
      this.message = message;
      this.containerEl = document.createElement("div");
      this.containerEl.textContent = message;
      window.__notices = window.__notices || [];
      window.__notices.push(message);
      if (timeout !== 0) {
        setTimeout(() => this.hide(), timeout || 3000);
      }
    }
    hide() {}
  }

  class Setting {
    constructor(containerEl) {
      this.containerEl = containerEl;
      this.settingEl = document.createElement("div");
      containerEl.appendChild(this.settingEl);
    }
    setName() {
      return this;
    }
    setDesc() {
      return this;
    }
    addDropdown(cb) {
      cb({
        addOption() {
          return this;
        },
        setValue() {
          return this;
        },
        onChange() {
          return this;
        },
      });
      return this;
    }
    addSlider(cb) {
      cb({
        setLimits() {
          return this;
        },
        setValue() {
          return this;
        },
        setDynamicTooltip() {
          return this;
        },
        onChange() {
          return this;
        },
      });
      return this;
    }
    addToggle(cb) {
      cb({
        setValue() {
          return this;
        },
        onChange() {
          return this;
        },
      });
      return this;
    }
    addText(cb) {
      cb({
        setPlaceholder() {
          return this;
        },
        setValue() {
          return this;
        },
        onChange() {
          return this;
        },
      });
      return this;
    }
    addButton(cb) {
      cb({
        setButtonText() {
          return this;
        },
        setIcon() {
          return this;
        },
        onClick() {
          return this;
        },
      });
      return this;
    }
  }

  window.__obsidian = {
    Plugin,
    Component,
    ItemView,
    FileView,
    PluginSettingTab,
    Setting,
    Notice,
    TFile,
    normalizePath: normalize,
    setIcon: () => {},
  };

  window.__makeApp = function (seed) {
    const app = createVault();
    app.manifest = { id: "heic-image-preview", dir: ".obsidian/plugins/heic-image-preview" };
    if (seed) {
      for (const key of Object.keys(seed)) {
        app.__seed(key, seed[key]);
      }
    }
    return app;
  };
})();
