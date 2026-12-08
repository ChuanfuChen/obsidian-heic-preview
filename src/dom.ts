type CssProps = Record<string, string>;

/**
 * 写入 CSS 自定义属性（`--name`）。
 *
 * 优先调用 Obsidian 提供的 `setCssProps()`——这是官方推荐的样式写入方式，
 * 也满足社区审核对「不要直接赋值 style」的要求；在尚未提供该 API 的旧版本上
 * 退回 `style.setProperty()`，两者设置的都是自定义属性，行为一致。
 */
export function setCss(el: HTMLElement, props: CssProps): void {
  if (typeof el.setCssProps === "function") {
    el.setCssProps(props);
    return;
  }
  for (const [key, value] of Object.entries(props)) {
    el.style.setProperty(key, value);
  }
}
