# 发布与上架指南（维护者自用）

> 适用时间：2026-12。Obsidian 已把提交入口从「给 `obsidian-releases` 提 PR」改成 **community.obsidian.md 的开发者面板**，旧教程里让你 fork 仓库改 `community-plugins.json` 的步骤已经作废。

---

## 0. 前置条件

| 需要 | 说明 |
| --- | --- |
| GitHub 账号 | [ChuanfuChen](https://github.com/ChuanfuChen) ✅ |
| Obsidian 账号 | 用于登录 community.obsidian.md，没有就现注册一个（免费） |
| 仓库根目录必备文件 | `README.md`、`LICENSE`、`manifest.json` |

---

## 1. 首次发布：把代码推上 GitHub

```bash
cd obsidian-heic-preview
git init
git add .
git commit -m "feat: initial release"

# 先在 GitHub 网页上建空仓库 obsidian-heic-preview（不要勾选 README/.gitignore）
git branch -M main
git remote add origin https://github.com/ChuanfuChen/obsidian-heic-preview.git
git push -u origin main
```

> `main.js` 已被 `.gitignore` 排除——它由 CI 或本地构建产出，只作为 Release 附件分发。这样仓库里不会出现 2 MB 的构建产物 diff。

---

## 2. 版本号要同步三处

| 文件 | 字段 | 当前 |
| --- | --- | --- |
| `manifest.json` | `version` | `1.0.0` |
| `package.json` | `version` | `1.0.0` |
| `versions.json` | 键名 = 插件版本，值 = 最低 Obsidian 版本 | `{"1.0.0": "1.4.0"}` |

三者不一致会导致「安装后提示版本错误」或「更新不生效」。版本必须是 `x.y.z`，不能带 `v`。

---

## 3. 本地自检（提交前必跑）

```bash
npm ci
npm run build     # tsc 类型检查 + esbuild 压缩构建
npm run lint      # 官方 eslint-plugin-obsidianmd；要求 0 error
npm test          # 真实 Chromium 端到端（需要 playwright）
```

`npm run lint` 用的是 Obsidian 官方规则集，和社区自动审核同源，**这是最省事的一道预检**。

---

## 4. 打 tag 并创建 Release

Release 的 **tag 必须与 `manifest.json` 的 `version` 完全一致**（`1.0.0`，不是 `v1.0.0`），且必须上传三个附件：`main.js`、`manifest.json`、`styles.css`。

### 方式 A：命令行（推荐）

```bash
npm run build
gh release create 1.0.0 main.js manifest.json styles.css \
  --title "1.0.0" \
  --notes "Initial release: HEIC/HEIF preview with zoom, pan, embeds and PNG conversion."
```

### 方式 B：网页

1. GitHub → Releases → **Draft a new release**
2. Tag: `1.0.0` → *Create new tag on publish*
3. 拖入 `main.js`、`manifest.json`、`styles.css`
4. Publish release

### 方式 C：推 tag 让 CI 自动发

仓库已带 `.github/workflows/release.yml`。配置好后只需：

```bash
git tag 1.0.0 && git push origin 1.0.0
```

CI 会构建、校验 tag 与 manifest 是否一致，并自动创建 Release 并附上三个文件。

---

## 5. 提交到社区目录

1. 打开 <https://community.obsidian.md>，用 **Obsidian 账号**登录
2. 在个人资料里 **绑定 GitHub 账号**（用于验证仓库归属）
3. 进入开发者面板 → **Add plugin / Add a plugin or theme**
4. 选择仓库 `ChuanfuChen/obsidian-heic-preview`
5. 目录会读取**默认分支 HEAD 上的 `manifest.json`**，所以提交前务必已 push
6. 确认 `id`、`name`、`description` 无误后提交

提交后**自动审核几分钟出结果**，面板里会直接列出需要修正的项。有问题就改代码 → 升版本号 → 发新 Release → 重新提交。

---

## 6. 官方硬性规则（已在仓库中满足）

| 规则 | 本仓库状态 |
| --- | --- |
| `id` 全局唯一，且不能包含 `obsidian` | `heic-image-preview` ✅ |
| `description` ≤ 250 字符、以句号结尾、无 emoji、动词开头、**不得出现 "Obsidian" 这个词** | 已改为 `Preview HEIC and HEIF images directly in your vault, ...` ✅ |
| 使用 Node/Electron API 必须 `isDesktopOnly: true` | ✅ |
| 命令 ID 里不要重复插件 ID（Obsidian 会自动加前缀） | `convert-heic-to-png` / `clear-heic-cache` ✅ |
| 不接受捐赠就别写 `fundingUrl` | 未写 ✅ |
| 不能用 `innerHTML` 拼动态内容 / `eval` / 运行时拉远程代码 | ✅ |
| 避免 `console.log` 噪音 | 源码无 console 调用 ✅ |
| 必须正确卸载（事件、DOM、定时器） | ✅ |
| `LICENSE` 必须是**可被识别**的标准许可证全文 | MIT 全文，第三方声明已拆到 `THIRD-PARTY-NOTICES.md` ✅ |
| CSS 不要用 `!important` | 已改用 `.workspace-leaf-content .heic-image-view` 提权 ✅ |
| 官方 lint 0 error | ✅（剩 1 个 warning：未采用 1.13 声明式设置 API） |

---

## 6.5 审核面板各条目的含义（2026-12 实测）

第一次提交（1.0.0，commit 90d67aa）的面板结果：

| 条目 | 级别 | 含义 | 处理 |
| --- | --- | --- | --- |
| description 含 "Obsidian" | **Error（阻断）** | 目录本身就在 Obsidian 里，描述里再写一遍是冗余 | 改成 "in your vault" |
| 仓库没有可识别的许可证 | Warning | GitHub 的 licensee 认不出 `LICENSE`——当时文件末尾粘了 THIRD-PARTY NOTICE，破坏了 MIT 模板匹配 | `LICENSE` 只留纯 MIT 全文，第三方声明拆成 `THIRD-PARTY-NOTICES.md` |
| CSS 用了 `!important` | Warning | 官方要求用更高优先级选择器或 CSS 变量替代 | 改为 `.workspace-leaf-content .heic-image-view { padding: 0 }` |
| 缺少 GitHub artifact attestations | Recommendation | 建议用 Actions 构建并附溯源证明，便于用户校验产物来源 | 非阻断；要消掉得由 CI 构建并发版 |
| `Sets styles directly instead of using CSS classes, setCssProps, or setCssStyles`（`src/view.ts`） | **Error（阻断）** | 直接给元素赋 `style` 属性。注意 `element.style.x = ""` 这种「清空」也会被判定，不能侥幸 | 全部改写为 `setCss()` → `setCssProps({ "--heic-tx": … })`，CSS 里用 `var()` 消费；`styles.css` 中 `transform` 改由变量驱动 |
| Vault Read / Vault Write | Pass | 行为审计通过 | 无需处理 |

---

## 7. 上架之后：发新版

不需要再次提交。只要：

```bash
# 1) 改 manifest.json / package.json / versions.json 的版本号
# 2) 构建 + 自检
npm run build && npm run lint
# 3) 打 tag 发 Release（tag 与新版本号一致）
git commit -am "chore: release 1.0.1" && git push
gh release create 1.0.1 main.js manifest.json styles.css --title 1.0.1 --generate-notes
```

Obsidian 会在用户端检查 tag = manifest 版本，并据此推送更新。若提高了 `minAppVersion`，记得同步写进 `versions.json`。

---

## 8. 上架后可以做的推广

- 论坛：<https://forum.obsidian.md/c/share-showcase/9>
- Discord：`#updates` 频道（需要 `developer` 角色）
- 中文社区：Obsidian 中文论坛 / 少数派 / 即刻
- 在自己的 README 顶部放一张真实截图（Obsidian 目录页会直接抓取仓库 README 渲染）

---

## 9. 常见退回原因速查

| 审核意见 | 根因 | 处理 |
| --- | --- | --- |
| Tag/version mismatch | tag 写成 `v1.0.0` | 重新发不带 `v` 的 tag |
| Missing release assets | Release 里没传 `main.js` | 补传三个附件 |
| id already taken | 与他人插件重名 | 改 `manifest.json` 的 `id`（目录页会给出建议） |
| Command id duplicates plugin id | 命令 id 里含插件 id | 去掉重复部分 |
| Uses Node API on mobile | 用了 `fs` 等但没设 `isDesktopOnly` | 设 `true` |
| ESLint errors | 违反官方规则集 | 本地 `npm run lint` 修掉再提 |
| Description too long / no period | 描述不合规 | 改短句 + 句号 |

---

## 10. 本次发布的具体待办

- [x] `manifest.json` 的 `author` / `authorUrl` 已是 `ChuanfuChen`
- [x] `LICENSE` 版权人已填 `ChuanfuChen`
- [ ] 在 GitHub 建仓库并 push
- [ ] 打 tag 并发 Release：`gh release create 1.0.0 main.js manifest.json styles.css --title 1.0.0 --generate-notes`
- [ ] community.obsidian.md 登录 → 绑定 GitHub → Add plugin
- [ ] 上架后补一张真实截图到 README 顶部
