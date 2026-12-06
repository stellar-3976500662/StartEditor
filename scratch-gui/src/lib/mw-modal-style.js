/*
 * 弹窗样式（外形）
 * ---------------------------------------------------------------------------
 * 「窗口样式」（MistWarp / macOS / Windows 10）只负责按钮长得像哪一套系统，
 * 窗口本身的六个可调项统一由这里管：
 *   radius     窗口四角有多圆
 *   barHeight  顶部标题栏有多厚
 *   buttons    按钮组靠左还是靠右
 *   titleAlign 标题靠左 / 居中 / 靠右
 *   borderWidth 外描边粗细（0 = 没有描边）
 *   shadow     阴影强度（0 = 完全压平，100 = 压在手下的重量感）
 *
 * 做法：往 <head> 里放一张固定的样式表，值通过 CSS 变量写进去。
 * 这样所有窗口（window-manager 建的、addon 自己建的一律带 .addon-window）
 * 都会实时跟着变，包括设置窗口本身——拖动滑条时能直接看到效果。
 *
 * 为什么选择器要写成 `html body .addon-window-*`：
 * window-manager 把尺寸写在内联 style 里，窗口主题（macos.css / windows10.css）
 * 又用 !important 覆盖了一遍。内联样式打不过 !important，所以这里必须用
 * !important + 更高特异性（0,1,2）才能稳定压住两者。
 */

const STORAGE_KEY = 'ste:modal-style';
const STYLE_ID = 'ste-modal-style';
const CHANGE_EVENT = 'ste-modal-style-change';

const STORAGE_VERSION = 2;

const LIMITS = {
    radius: [0, 28],
    barHeight: [24, 72],
    borderWidth: [0, 4],
    shadow: [0, 100]
};

const DEFAULTS = {
    radius: 12,
    barHeight: 36,
    buttons: 'right',
    titleAlign: 'left',
    borderWidth: 1,
    shadow: 55
};

const OPTIONS = {
    buttons: ['left', 'right'],
    titleAlign: ['left', 'center', 'right']
};

const clamp = (value, [min, max]) => Math.min(max, Math.max(min, value));

/*
 * 阴影强度 → 两层投影。0 直接给 none（完全压平），
 * 55 左右正好是窗口系统原来那套 0 16 40 / 0 2 8 的观感，
 * 往上加的是「离桌面更高」的扩散范围，不是单纯加深颜色。
 */
const shadowCss = value => {
    if (!value) return 'none';
    const t = clamp(value, LIMITS.shadow) / 100;
    const farAlpha = (0.1 + (0.24 * t)).toFixed(3);
    const nearAlpha = (0.04 + (0.11 * t)).toFixed(3);
    const farY = Math.round(6 + (18 * t));
    const farBlur = Math.round(14 + (34 * t));
    const nearY = Math.round(1 + (3 * t));
    const nearBlur = Math.round(3 + (7 * t));
    return `0 ${farY}px ${farBlur}px rgba(0, 0, 0, ${farAlpha}), ` +
        `0 ${nearY}px ${nearBlur}px rgba(0, 0, 0, ${nearAlpha})`;
};

const normalize = raw => {
    const source = raw && typeof raw === 'object' ? raw : {};
    const radius = Number.parseFloat(source.radius);
    const barHeight = Number.parseFloat(source.barHeight);
    const borderWidth = Number.parseFloat(source.borderWidth);
    const shadow = Number.parseFloat(source.shadow);
    return {
        radius: Number.isFinite(radius) ? Math.round(clamp(radius, LIMITS.radius)) : DEFAULTS.radius,
        barHeight: Number.isFinite(barHeight) ? Math.round(clamp(barHeight, LIMITS.barHeight)) : DEFAULTS.barHeight,
        buttons: OPTIONS.buttons.includes(source.buttons) ? source.buttons : DEFAULTS.buttons,
        titleAlign: OPTIONS.titleAlign.includes(source.titleAlign) ? source.titleAlign : DEFAULTS.titleAlign,
        // 老配置里没有这两个字段：缺省吃默认值，不报错也不丢原来的四项
        borderWidth: Number.isFinite(borderWidth) ?
            Math.round(clamp(borderWidth, LIMITS.borderWidth)) : DEFAULTS.borderWidth,
        shadow: Number.isFinite(shadow) ? Math.round(clamp(shadow, LIMITS.shadow)) : DEFAULTS.shadow
    };
};

let current = null;

const readStored = () => {
    try {
        const raw = localStorage.getItem(STORAGE_KEY);
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        const source = Object.assign({}, parsed);
        if (source.v !== STORAGE_VERSION) {
            // 旧默认顶栏是 44px，偏厚；没动过这一项（或正好停在旧默认）就收到新默认，
            // 用户自己调过的其它数值一律保留。
            const legacyBar = Number.parseFloat(source.barHeight);
            if (!Number.isFinite(legacyBar) || Math.round(legacyBar) === 44) {
                source.barHeight = DEFAULTS.barHeight;
            }
            source.v = STORAGE_VERSION;
            try {
                localStorage.setItem(STORAGE_KEY, JSON.stringify(source));
            } catch (err) {
                // 写不进去就只在本次会话用新默认
            }
        }
        return normalize(source);
    } catch (err) {
        return null;
    }
};

const getModalStyle = () => {
    if (!current) current = readStored() || {...DEFAULTS};
    return {...current};
};

const buildCss = style => {
    // 标题现在是「图标 + 文字」的 flex 行，text-align 管不到，得用 justify-content
    const titleJustify = {left: 'flex-start', center: 'center', right: 'flex-end'}[style.titleAlign] ||
        'flex-start';
    const hasBorder = style.borderWidth > 0;
    const borderStyle = hasBorder ? 'solid' : 'none';
    const borderColor = hasBorder ? 'var(--ui-black-transparent, rgba(0, 0, 0, 0.12))' : 'transparent';
    const shadow = shadowCss(style.shadow);

    return `/* 由「设置 → 外观 → 弹窗样式」生成，改动会立即生效 */
:root {
    --ste-modal-radius: ${style.radius}px;
    --ste-modal-bar-h: ${style.barHeight}px;
    --ste-modal-border-w: ${style.borderWidth}px;
    --ste-modal-title-align: ${style.titleAlign};
}

html body .addon-window {
    border-radius: var(--ste-modal-radius) !important;
    /* 描边必须显式写 width/style/color：window-manager 把
       border: 1px solid … 写在内联 style 里，只改宽度会被内联声明整条压回去 */
    border-width: var(--ste-modal-border-w) !important;
    border-style: ${borderStyle} !important;
    border-color: ${borderColor} !important;
    /* 阴影同理：内联 style 里的两层投影必须用 !important 盖掉，
       磨砂玻璃主题也用 !important 改这里，所以特异性提到 html body（0,1,2） */
    box-shadow: ${shadow} !important;
}

html body .addon-window-content {
    border-radius: 0 0 var(--ste-modal-radius) var(--ste-modal-radius) !important;
}

html body .addon-window-header {
    box-sizing: border-box !important;
    position: relative !important;
    height: var(--ste-modal-bar-h) !important;
    min-height: var(--ste-modal-bar-h) !important;
    max-height: var(--ste-modal-bar-h) !important;
    padding-top: 0 !important;
    padding-bottom: 0 !important;
    align-items: center !important;
    column-gap: 10px !important;
}

html body .addon-window-title {
    flex: 1 1 auto !important;
    order: ${style.buttons === 'left' ? 2 : 1} !important;
    min-width: 0 !important;
    display: flex !important;
    align-items: center !important;
    justify-content: ${titleJustify} !important;
    text-align: var(--ste-modal-title-align) !important;
}

/* 居中时要真的居中：flex 布局里标题只占「按钮之外的那一段」，
   按钮靠左时居中会整体偏右。所以居中态改成绝对定位到窗口正中，
   宽度留出两侧按钮的空间，标题过长同样省略号截断。 */
html[data-ste-modal-title="center"] body .addon-window-header {
    justify-content: ${style.buttons === 'left' ? 'flex-start' : 'flex-end'} !important;
    column-gap: 0 !important;
}

html[data-ste-modal-title="center"] body .addon-window-title {
    position: absolute !important;
    top: 0 !important;
    bottom: 0 !important;
    left: 50% !important;
    display: flex !important;
    align-items: center !important;
    justify-content: center !important;
    width: 66% !important;
    max-width: 66% !important;
    padding: 0 !important;
    transform: translateX(-50%) !important;
    text-align: center !important;
}

html body .addon-window-controls {
    flex: 0 0 auto !important;
    order: ${style.buttons === 'left' ? 1 : 2} !important;
}

/* 窄屏下窗口铺满整屏，圆角会变成「屏幕缺角」，这里直接压平 */
@media only screen and (max-width: 900px) {
    html body .addon-window,
    html body .addon-window-content {
        border-radius: 0 !important;
    }
}
`;
};

let styleElement = null;

const ensureStyleElement = () => {
    if (styleElement && styleElement.isConnected) return styleElement;
    styleElement = document.getElementById(STYLE_ID);
    if (!styleElement) {
        styleElement = document.createElement('style');
        styleElement.id = STYLE_ID;
        document.head.appendChild(styleElement);
    }
    return styleElement;
};

const applyModalStyle = style => {
    if (typeof document === 'undefined') return;
    const normalized = normalize(style);
    ensureStyleElement().textContent = buildCss(normalized);
    const root = document.documentElement;
    if (root && root.getAttribute('data-ste-modal-title') !== normalized.titleAlign) {
        root.setAttribute('data-ste-modal-title', normalized.titleAlign);
    }
};

const notify = () => {
    try {
        window.dispatchEvent(new CustomEvent(CHANGE_EVENT, {detail: getModalStyle()}));
    } catch (err) {
        // 极老的环境没有 CustomEvent 构造器：调用方仍能用 setModalStyle 的返回值
        // 更新自己的 state，只是别的订阅者收不到通知。
    }
};

const setModalStyle = patch => {
    const next = normalize({...getModalStyle(), ...(patch || {})});
    current = next;
    try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(Object.assign({}, next, {v: STORAGE_VERSION})));
    } catch (err) {
        // 隐私模式 / file:// 下写不了就只在本次会话生效
    }
    applyModalStyle(next);
    notify();
    return {...next};
};

const resetModalStyle = () => {
    current = {...DEFAULTS};
    try {
        localStorage.removeItem(STORAGE_KEY);
    } catch (err) {
        // ignore
    }
    applyModalStyle(current);
    notify();
    return {...current};
};

const initModalStyle = () => {
    applyModalStyle(getModalStyle());
    return getModalStyle();
};

const subscribeModalStyle = callback => {
    if (typeof window === 'undefined') return () => {};
    const handler = event => callback(event.detail || getModalStyle());
    window.addEventListener(CHANGE_EVENT, handler);
    return () => window.removeEventListener(CHANGE_EVENT, handler);
};

export {
    DEFAULTS as MODAL_STYLE_DEFAULTS,
    LIMITS as MODAL_STYLE_LIMITS,
    shadowCss as modalShadowCss,
    getModalStyle,
    applyModalStyle,
    setModalStyle,
    resetModalStyle,
    initModalStyle,
    subscribeModalStyle
};
