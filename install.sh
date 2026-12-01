#!/usr/bin/env bash
# 把插件安装到指定 Obsidian 仓库
# 用法: ./install.sh /path/to/your/vault
set -euo pipefail

PLUGIN_DIR="$(cd "$(dirname "$0")" && pwd)"

VAULT="${1:-}"
if [[ -z "$VAULT" ]]; then
  echo "用法: ./install.sh <你的仓库路径>"
  echo "例如: ./install.sh ~/Documents/MyVault"
  exit 1
fi

# 转成绝对路径（支持相对路径 / ~）
VAULT="$(cd "$VAULT" 2>/dev/null && pwd || true)"
if [[ -z "$VAULT" || ! -d "$VAULT/.obsidian" ]]; then
  echo "找不到 .obsidian 目录 —— 请确认这是一个 Obsidian 仓库根目录"
  exit 1
fi

DEST="$VAULT/.obsidian/plugins/heic-image-preview"
mkdir -p "$DEST"
cp "$PLUGIN_DIR/manifest.json" "$PLUGIN_DIR/main.js" "$PLUGIN_DIR/styles.css" "$DEST/"

echo "已安装到: $DEST"
echo "接下来在 Obsidian 中: 设置 → 第三方插件 → 刷新 → 启用「HEIC Image Preview」"
