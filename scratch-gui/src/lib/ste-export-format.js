/*
 * 导出格式
 * ---------------------------------------------------------------------------
 * 「文件 → 保存到本地」先问一句要哪种格式，再真正落盘：
 *   .sb3  标准 Scratch 3 项目，原样导出
 *   .star Start Editor 自有格式
 *   .rj   RemixWarp 作品格式
 *
 * 对话框直接用窗口系统创建（和提示窗同一套），因此它会自动带上标题图标、
 * 圆角、顶栏厚度、按钮位置——「设置 → 弹窗样式」里调的东西这里全部生效。
 */
import WindowManager from '../addons/window-system/window-manager';

const STYLE_ID = 'ste-export-format-style';

const CSS = `
.ste-exp-wrap {
    display: flex;
    flex-direction: column;
    gap: 10px;
    box-sizing: border-box;
    min-height: 100%;
    padding: 14px 16px 12px;
    font-family: inherit;
    color: var(--text-primary, #2d3748);
}
.ste-exp-lead {
    margin: 0 0 2px;
    font-size: 12px;
    line-height: 1.55;
    color: var(--text-primary-transparent, rgba(87, 94, 117, 0.72));
}
.ste-exp-list {
    display: flex;
    flex-direction: column;
    gap: 8px;
}
.ste-exp-card {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr);
    align-items: start;
    gap: 10px;
    width: 100%;
    padding: 10px 12px;
    border: 1px solid var(--ui-black-transparent, rgba(0, 0, 0, 0.1));
    border-radius: 10px;
    background: var(--ui-modal-background, #fff);
    color: inherit;
    text-align: left;
    cursor: pointer;
    transition: border-color .15s ease, background-color .15s ease, transform .15s ease, box-shadow .15s ease;
}
.ste-exp-card:hover {
    border-color: var(--looks-secondary, #4c97ff);
    background: var(--ui-tertiary, #eef1f5);
}
.ste-exp-card:active { transform: translateY(1px); }
.ste-exp-card:focus-visible {
    outline: none;
    border-color: var(--looks-secondary, #4c97ff);
    box-shadow: 0 0 0 3px var(--looks-transparent, rgba(76, 151, 255, .22));
}
.ste-exp-ext {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-width: 46px;
    height: 26px;
    padding: 0 6px;
    border-radius: 7px;
    background: var(--ui-tertiary, #eef1f5);
    color: var(--text-primary, #575e75);
    font-family: ui-monospace, Menlo, Consolas, monospace;
    font-size: 11px;
    font-weight: 700;
    letter-spacing: .02em;
}
.ste-exp-card[data-format="star"] .ste-exp-ext {
    background: var(--looks-secondary, #4c97ff);
    color: #fff;
}
.ste-exp-main { display: flex; flex-direction: column; gap: 3px; min-width: 0; }
.ste-exp-title {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: 12.5px;
    font-weight: 700;
}
.ste-exp-tag {
    padding: 1px 6px;
    border-radius: 999px;
    background: var(--looks-transparent, rgba(76, 151, 255, .18));
    color: var(--looks-secondary, #3373cc);
    font-size: 10px;
    font-weight: 700;
}
.ste-exp-desc {
    font-size: 11.5px;
    line-height: 1.5;
    color: var(--text-primary-transparent, rgba(87, 94, 117, 0.75));
}
.ste-exp-foot {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    margin-top: auto;
    padding-top: 6px;
    font-size: 11px;
    color: var(--text-primary-transparent, rgba(87, 94, 117, 0.6));
}
.ste-exp-cancel {
    padding: 6px 14px;
    border: 1px solid var(--ui-black-transparent, rgba(0, 0, 0, 0.12));
    border-radius: 8px;
    background: transparent;
    color: var(--text-primary, #575e75);
    font-size: 12px;
    font-weight: 600;
    cursor: pointer;
}
.ste-exp-cancel:hover { background: var(--ui-black-transparent, rgba(0, 0, 0, .06)); }
`;

const ensureStyle = () => {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = CSS;
    document.head.appendChild(style);
};

const FORMATS = [
    {
        value: 'sb3',
        ext: '.sb3',
        title: 'Scratch 3 项目',
        tag: '通用',
        desc: '标准格式，Scratch 3、TurboWarp、Bilup 都能直接打开。'
    },
    {
        value: 'star',
        ext: '.star',
        title: 'Start Editor 项目',
        tag: '推荐',
        desc: '资源零压缩直存、结构清单随包携带，导入时少解一层、少占内存。'
    },
    {
        value: 'rj',
        ext: '.rj',
        title: 'RemixWarp 作品',
        tag: '兼容',
        desc: '按 sb3 结构打包、后缀改为 .rj，交给 RemixWarp 读取。'
    }
];

/**
 * 弹出「选择导出格式」窗口。
 * @param {object} [options] 可选项
 * @param {string} [options.defaultFormat] 高亮/回车默认选中的格式
 * @returns {Promise<string|null>} 选中的格式值，取消返回 null
 */
const chooseExportFormat = (options = {}) => new Promise(resolve => {
    ensureStyle();

    const win = WindowManager.createWindow({
        id: 'steExportModal',
        title: '选择导出格式',
        titleIcon: 'folder-open',
        width: 480,
        height: 330,
        resizable: false,
        maximizable: false,
        minimizable: false,
        closable: true,
        modal: true,
        alwaysOnTop: true
    });

    let settled = false;
    let onKeyDown = null;
    const finish = value => {
        if (settled) return;
        settled = true;
        if (onKeyDown) document.removeEventListener('keydown', onKeyDown, true);
        try {
            win.close();
        } catch (err) {
            // 已经关掉就算了
        }
        resolve(value);
    };

    const wrap = document.createElement('div');
    wrap.className = 'ste-exp-wrap';

    const lead = document.createElement('p');
    lead.className = 'ste-exp-lead';
    lead.textContent = '同一个作品，三种落盘方式。选定之后会立刻开始保存。';
    wrap.appendChild(lead);

    const list = document.createElement('div');
    list.className = 'ste-exp-list';

    FORMATS.forEach((format, index) => {
        const card = document.createElement('button');
        card.type = 'button';
        card.className = 'ste-exp-card';
        card.dataset.format = format.value;

        const ext = document.createElement('span');
        ext.className = 'ste-exp-ext';
        ext.textContent = format.ext;

        const main = document.createElement('span');
        main.className = 'ste-exp-main';

        const title = document.createElement('span');
        title.className = 'ste-exp-title';
        title.appendChild(document.createTextNode(format.title));
        if (format.tag) {
            const tag = document.createElement('span');
            tag.className = 'ste-exp-tag';
            tag.textContent = format.tag;
            title.appendChild(tag);
        }

        const desc = document.createElement('span');
        desc.className = 'ste-exp-desc';
        desc.textContent = format.desc;

        main.appendChild(title);
        main.appendChild(desc);
        card.appendChild(ext);
        card.appendChild(main);
        card.addEventListener('click', () => finish(format.value));
        list.appendChild(card);

        if (options.defaultFormat === format.value || (!options.defaultFormat && index === 0)) {
            card.dataset.default = '1';
        }
    });

    wrap.appendChild(list);

    const foot = document.createElement('div');
    foot.className = 'ste-exp-foot';

    const hint = document.createElement('span');
    hint.textContent = '.star 只有 Start Editor 能打开；要分享给别人，选 .sb3。';

    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.className = 'ste-exp-cancel';
    cancel.textContent = '取消';
    cancel.addEventListener('click', () => finish(null));

    foot.appendChild(hint);
    foot.appendChild(cancel);
    wrap.appendChild(foot);

    onKeyDown = e => {
        if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            finish(null);
            return;
        }
        if (e.key === 'Enter') {
            const active = wrap.querySelector('.ste-exp-card[data-default="1"]');
            if (active) {
                e.preventDefault();
                e.stopPropagation();
                finish(active.dataset.format);
            }
        }
    };

    const origOnClose = win.onClose;
    win.onClose = () => {
        if (!settled) {
            settled = true;
            document.removeEventListener('keydown', onKeyDown, true);
            resolve(null);
        }
        try {
            origOnClose();
        } catch (err) {
            // ignore
        }
    };

    win.setContent(wrap);
    win.center().show();

    setTimeout(() => {
        document.addEventListener('keydown', onKeyDown, true);
        const first = wrap.querySelector('.ste-exp-card[data-default="1"]') ||
            wrap.querySelector('.ste-exp-card');
        if (first) first.focus();
    }, 20);
});

export {
    FORMATS as EXPORT_FORMATS,
    chooseExportFormat
};
