/**
 * 完整描述文本框。
 *
 * 卡面和状态效果列表只显示简短描述；较长的文字通过这里统一展示。
 * 文本框会显示在触发它的元素附近（卡牌、状态效果列表项），
 * 同一时间只显示一条描述，新的 open 会替换掉旧的内容。
 */

export interface DescriptionPanelOptions {
    /** 当前描述的来源对象，用于判断同一条描述是否被再次点击。 */
    source?: unknown;
    /** 描述类别，例如「action-card」「status-effect」，便于外部精确关闭。 */
    tag?: string;
    /** 返回 false 时，该描述已失效，文本框会自动关闭。 */
    isValid?: () => boolean;
    /** 文本框的定位参照物，通常是被点击的卡牌或状态效果列表项。 */
    anchor?: HTMLElement | null;
}

/** 文本框与参照物之间的间距（像素）。 */
const ANCHOR_GAP = 8;
/** 文本框与窗口边缘之间至少保留的距离（像素）。 */
const VIEWPORT_MARGIN = 8;

class DescriptionPanel {
    private panel: HTMLElement | null = null;
    private titleElement: HTMLElement | null = null;
    private bodyElement: HTMLElement | null = null;
    private closeButton: HTMLElement | null = null;
    private boundButton: HTMLElement | null = null;
    private boundResize = false;

    private source: unknown = null;
    private tag: string | null = null;
    private isValid: (() => boolean) | null = null;
    private anchor: HTMLElement | null = null;

    /** 延迟取得页面元素，以便模块可以在 DOM 就绪前被导入。 */
    private ensureElements(): HTMLElement | null {
        if (this.panel !== null && this.panel.isConnected) return this.panel;

        this.panel = document.getElementById("description-panel");
        this.titleElement = document.getElementById("description-panel-title");
        this.bodyElement = document.getElementById("description-panel-body");
        this.closeButton = document.getElementById("description-panel-close");

        if (this.closeButton !== null && this.boundButton !== this.closeButton) {
            this.closeButton.addEventListener("click", () => this.close());
            this.boundButton = this.closeButton;
        }
        if (!this.boundResize && typeof window !== "undefined" && window.addEventListener) {
            // 窗口尺寸变化时重新贴到参照物旁边。
            window.addEventListener("resize", () => {
                if (this.isVisible()) this.placeAt(this.anchor);
            });
            this.boundResize = true;
        }
        return this.panel;
    }

    /**
     * 打开文本框，显示一条完整描述。
     * @param title 标题，通常是卡牌或状态效果的名称。
     * @param text 完整描述；使用 textContent 赋值，因此换行和特殊字符都能正常显示。
     */
    open(title: string, text: string, options: DescriptionPanelOptions = {}) {
        const panel = this.ensureElements();
        if (panel === null || this.titleElement === null || this.bodyElement === null) return;

        this.source = options.source ?? null;
        this.tag = options.tag ?? null;
        this.isValid = options.isValid ?? null;
        this.anchor = options.anchor ?? null;

        this.titleElement.textContent = title;
        this.bodyElement.textContent = text;
        panel.style.display = "block";
        // 先显示再定位，才能拿到文本框的实际尺寸。
        this.placeAt(this.anchor);
    }

    /** 同一条描述再次点击时关闭，否则打开。 */
    toggle(title: string, text: string, options: DescriptionPanelOptions = {}) {
        if (this.isOpenFor(options.source)) {
            this.close();
        } else {
            this.open(title, text, options);
        }
    }

    /** 手动关闭文本框。 */
    close() {
        if (this.panel !== null) this.panel.style.display = "none";
        this.source = null;
        this.tag = null;
        this.isValid = null;
        this.anchor = null;
    }

    /** 按类别关闭，用于「取消选中卡牌」等场景。 */
    closeTag(tag: string) {
        if (this.tag === tag) this.close();
    }

    /** 当前文本框是否正在展示该来源的描述。 */
    isOpenFor(source: unknown): boolean {
        return source !== null && source !== undefined && this.source === source && this.isVisible();
    }

    private isVisible(): boolean {
        return this.panel !== null && this.panel.style.display !== "none" && this.panel.style.display !== "";
    }

    /**
     * 把文本框放到参照物旁边：优先显示在下方，空间不足时翻到上方；
     * 水平方向与参照物对齐，并限制在窗口内。
     * 没有参照物时退回左下角的默认位置。
     */
    private placeAt(anchor: HTMLElement | null) {
        const panel = this.panel;
        if (panel === null) return;

        panel.style.left = "";
        panel.style.top = "";
        panel.style.bottom = "";

        if (
            anchor === null ||
            !anchor.isConnected ||
            typeof anchor.getBoundingClientRect !== "function"
        ) {
            panel.style.left = "1vw";
            panel.style.bottom = "1vh";
            return;
        }

        const anchorRect = anchor.getBoundingClientRect();
        const width = panel.offsetWidth;
        const height = panel.offsetHeight;
        const viewportWidth = window.innerWidth;
        const viewportHeight = window.innerHeight;

        let left = anchorRect.left;
        if (left + width > viewportWidth - VIEWPORT_MARGIN) {
            // 右侧放不下时，让文本框的右边与参照物对齐。
            left = anchorRect.right - width;
        }
        left = Math.max(
            VIEWPORT_MARGIN,
            Math.min(left, viewportWidth - width - VIEWPORT_MARGIN)
        );

        let top = anchorRect.bottom + ANCHOR_GAP;
        if (top + height > viewportHeight - VIEWPORT_MARGIN) {
            // 下方放不下时翻到参照物上方。
            top = anchorRect.top - height - ANCHOR_GAP;
        }
        top = Math.max(
            VIEWPORT_MARGIN,
            Math.min(top, viewportHeight - height - VIEWPORT_MARGIN)
        );

        panel.style.left = `${Math.round(left)}px`;
        panel.style.top = `${Math.round(top)}px`;
    }

    /**
     * 检查当前描述的失效条件。
     * 在效果消失、卡牌取消选中、页面重绘等时机调用。
     */
    refresh() {
        if (this.isValid !== null && !this.isValid()) this.close();
    }
}

/** 全局唯一的完整描述文本框。 */
export const descriptionPanel = new DescriptionPanel();
