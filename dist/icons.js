/**
 * 共用的内联图标。
 *
 * 单独一个文件、零依赖：生之印（棋子角上的印记）和左下角教程入口
 * 都要用同一个四叶草，而 lifeMark ↔ tutorials 之间是有依赖的，
 * 图标放在这里就能避免循环引用。
 *
 * 用内联 SVG 而不是 emoji（🍀 之类）：emoji 在不同系统下字体覆盖情况不一，
 * 缺字时会退化成「⋮」这种竖排三点，看起来像按钮坏了。
 */
/** 棕底白四叶草，20×20，靠 CSS 控制尺寸。 */
export const CLOVER_SVG = `<svg viewBox="0 0 20 20" aria-hidden="true" focusable="false">
<circle cx="10" cy="10" r="9.4" fill="#7a4a1f" stroke="#f6e6c8" stroke-width="1.1"></circle>
<g fill="#ffffff">
<circle cx="10" cy="6.1" r="2.7"></circle>
<circle cx="6.1" cy="10" r="2.7"></circle>
<circle cx="13.9" cy="10" r="2.7"></circle>
<circle cx="10" cy="13.9" r="2.7"></circle>
</g>
<circle cx="10" cy="10" r="1.3" fill="#7a4a1f"></circle>
</svg>`;
//# sourceMappingURL=icons.js.map