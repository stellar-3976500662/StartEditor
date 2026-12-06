/*
 * 弹窗标题图标
 * ---------------------------------------------------------------------------
 * 每个弹窗的名字左边挂一个 24×24 的线性图标（线条 + 圆角端点，描边继承文字颜色），
 * 风格与设置侧边栏里的 lucide 图标一致，这样标题栏不再是「一行黑字」。
 *
 * 图标数据由 .builder-temp/gen-modal-icons.mjs 从 lucide-react 抽出来生成，
 * 见 ste-modal-icon-data.js —— 想加/换图标改生成脚本里的 NAMES 再跑一次。
 *
 * 这里只负责两件事：
 *   1. 窗口 id → 图标名（带后缀的 id 用最长前缀匹配，插件自己建的窗口也能认）
 *   2. 把标题元素重建成「图标 + 文字」两段，文字单独包一层是为了省略号截断
 *      （flex 容器上的 text-overflow 不生效，必须落在文字那个 span 上）
 */

import ICON_MARKUP from './ste-modal-icon-data';

// 描边宽度按 16px 显示时会自动变细，视觉上和 14px 的标题字重刚好配平
const ICON_SIZE = 16;

const DEFAULT_ICON = 'app-window';

// 窗口 id → 图标名。键统一小写，方便做前缀匹配。
const ID_ICONS = {
    // 编辑器主体
    'settingsmodal': 'settings',
    'steassetsmodal': 'images',
    'assetsmodal': 'folder-open',
    'costumelibrary': 'shirt',
    'spritelibrary': 'shapes',
    'backdroplibrary': 'image',
    'soundlibrary': 'music',
    'tipslibrary': 'lightbulb',
    'extensionlibrary': 'puzzle',
    'extensionmanagermodal': 'puzzle',
    'extensionmanagerconfirmdelete': 'puzzle',
    'customextensionmodal': 'puzzle',
    'customgallerymodal': 'layout-grid',
    'customproceduresmodal': 'blocks',
    'variablemanagermodal': 'variable',
    'promptmodal': 'square-pen',
    'simpledialog': 'message-square',
    'sliderprompt': 'sliders-horizontal',
    'usernamemodal': 'user-round',
    'fontmodal': 'type',
    'gitmodal': 'git-branch',
    'helpmodal': 'circle-help',
    'collaborationmodal': 'users',
    'connectionmodal': 'plug',
    'recordmodal': 'video',
    'securitymanagermodal': 'shield-check',
    'unknownplatformmodal': 'circle-alert',
    'invalidprojectmodal': 'file-warning',
    'restorepointmodal': 'history',
    'restorepointconfirmdialog': 'history',
    'mwprojectthememodal': 'palette',
    'projectassetsmanagermodal': 'folder-tree',
    'roturloginmodal': 'key-round',
    'roturconsentmodal': 'shield-check',
    'browsermodal': 'monitor',
    'telemetrymodal': 'activity',
    'webglmodal': 'triangle-alert',
    'debugger': 'bug',

    // 插件窗口
    'calculator': 'calculator',
    'todo': 'list-todo',
    'todo-edit': 'square-pen',
    'variable-manager': 'variable',
    'dev-inspector': 'terminal',
    'gamepad-settings': 'gamepad-2',
    'performance-report': 'gauge',
    'background': 'images',
    'simple-project-analyzer': 'scan-search',
    'project-complexity': 'network',
    'tw-create-theme-window': 'palette',
    'tw-gradient-creator-window': 'paintbrush',
    'tw-gradient-editor': 'paintbrush'
};

const resolveIconName = id => {
    if (!id) return DEFAULT_ICON;
    const lower = String(id).toLowerCase();
    if (ID_ICONS[lower]) return ID_ICONS[lower];

    // todo-edit-3、tw-gradient-editor-<uuid> 这类带后缀的 id：取最长的匹配前缀
    let bestKey = null;
    for (const key of Object.keys(ID_ICONS)) {
        if (lower === key || lower.startsWith(`${key}-`)) {
            if (!bestKey || key.length > bestKey.length) bestKey = key;
        }
    }
    return bestKey ? ID_ICONS[bestKey] : DEFAULT_ICON;
};

const iconSvg = name => {
    const inner = ICON_MARKUP[name];
    if (!inner) return '';
    return `<svg viewBox="0 0 24 24" width="${ICON_SIZE}" height="${ICON_SIZE}" ` +
        'fill="none" stroke="currentColor" stroke-width="2" ' +
        'stroke-linecap="round" stroke-linejoin="round" ' +
        `aria-hidden="true" focusable="false">${inner}</svg>`;
};

/**
 * 把标题元素重建成「图标 + 文字」。
 * @param {HTMLElement} titleElement .addon-window-title
 * @param {string} text 标题文案
 * @param {string} windowId 窗口 id，用来挑图标
 * @param {string} [iconName] 显式指定图标（没 id 或想特事特办时用）
 */
const setModalTitle = (titleElement, text, windowId, iconName) => {
    if (!titleElement) return;
    const name = iconName || resolveIconName(windowId);
    const markup = iconSvg(name);

    titleElement.textContent = '';

    if (markup) {
        const icon = document.createElement('span');
        icon.className = 'ste-modal-title-icon';
        icon.innerHTML = markup;
        titleElement.appendChild(icon);
    }

    const label = document.createElement('span');
    label.className = 'ste-modal-title-text';
    label.textContent = (text === null || typeof text === 'undefined') ? '' : String(text);
    titleElement.appendChild(label);

    // 方便排查「这个窗口到底命中哪个图标」
    titleElement.setAttribute('data-ste-icon', name || '');
};

export {setModalTitle, resolveIconName, iconSvg};
export default setModalTitle;
