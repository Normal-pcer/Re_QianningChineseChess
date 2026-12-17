/**
 * 共用的内联图标。
 *
 * 单独一个文件、零依赖：生之印的印记和左下角教程入口各用一枚，
 * 而 lifeMark ↔ tutorials 之间是有依赖的，图标放在这里就能避免循环引用。
 *
 * 用内联 SVG 而不是 emoji（🍀 之类）：emoji 在不同系统下字体覆盖情况不一，
 * 缺字时会退化成别的字符，看起来像按钮坏了。
 */
/** 深青底白四叶草，20×20，靠 CSS 控制尺寸。 */
export const CLOVER_SVG = `<svg viewBox="0 0 20 20" aria-hidden="true" focusable="false">
<circle cx="10" cy="10" r="9.4" fill="#2f5d50" stroke="#dff3e8" stroke-width="1.1"></circle>
<g fill="#ffffff">
<circle cx="10" cy="6.1" r="2.7"></circle>
<circle cx="6.1" cy="10" r="2.7"></circle>
<circle cx="13.9" cy="10" r="2.7"></circle>
<circle cx="10" cy="13.9" r="2.7"></circle>
</g>
<circle cx="10" cy="10" r="1.3" fill="#2f5d50"></circle>
</svg>`;
/** 「死之印」：棕色底白羽毛，20×20，与四叶草同尺寸。 */
export const FEATHER_SVG = `<svg viewBox="0 0 20 20" aria-hidden="true" focusable="false">
<circle cx="10" cy="10" r="9.4" fill="#7a4a1f" stroke="#f6e6c8" stroke-width="1.1"></circle>
<path fill="#ffffff" d="M15.2 4.8c-3.2.1-6.1 1.5-7.9 3.9-1 1.3-1.5 2.7-1.7 4.2l2.8-1.1 3.6-3.4-2.9 4.2-2.4 1.1 2.5 1.6 1.3-1.5c.9.4 2 .4 3-.1 2.2-1.1 2.7-4 1.7-8.9z"></path>
<path d="M4.8 15.8l6.1-6.6" stroke="#ffffff" stroke-width="1.15" stroke-linecap="round"></path>
</svg>`;
/**
 * 竖排三点（⋮），用作「更多 / 菜单」类入口的图标。
 * 用 currentColor，跟着按钮的文字颜色走。
 */
export const MORE_VERTICAL_SVG = `<svg viewBox="0 0 20 20" aria-hidden="true" focusable="false">
<g fill="currentColor">
<circle cx="10" cy="4" r="2.1"></circle>
<circle cx="10" cy="10" r="2.1"></circle>
<circle cx="10" cy="16" r="2.1"></circle>
</g>
</svg>`;
//# sourceMappingURL=icons.js.map