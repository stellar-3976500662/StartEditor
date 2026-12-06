/*
 * 给所有 range 输入同步填充比例（配合 css/range-ios.css 的 --se-range-p）。
 * 只在值变化 / 节点新增时写一个自定义属性，开销可以忽略。
 */

const FILL_VAR = '--se-range-p';

const updateFill = (el) => {
    if (!el || el.tagName !== 'INPUT' || el.type !== 'range') return;
    const min = Number.isFinite(parseFloat(el.min)) ? parseFloat(el.min) : 0;
    const max = Number.isFinite(parseFloat(el.max)) ? parseFloat(el.max) : 100;
    const value = Number.isFinite(parseFloat(el.value)) ? parseFloat(el.value) : min;
    const percent = max === min ? 0 : ((value - min) / (max - min)) * 100;
    el.style.setProperty(FILL_VAR, `${Math.max(0, Math.min(100, percent))}%`);
};

const scan = (root) => {
    if (!root || !root.querySelectorAll) return;
    if (root.tagName === 'INPUT') updateFill(root);
    root.querySelectorAll('input[type="range"]').forEach(updateFill);
};

const scheduleScan = (root) => {
    if (typeof requestAnimationFrame !== 'function') {
        scan(root);
        return;
    }
    requestAnimationFrame(() => scan(root));
};

document.addEventListener('input', (event) => updateFill(event.target), true);
document.addEventListener('change', (event) => updateFill(event.target), true);

// 设置弹窗、监视器面板都是后挂载的，初次渲染时补一遍
const observer = new MutationObserver((records) => {
    for (const record of records) {
        for (const node of record.addedNodes) {
            if (node.nodeType !== 1) continue;
            if (node.tagName === 'INPUT' || node.querySelector?.('input[type="range"]')) {
                scheduleScan(node);
                return;
            }
        }
    }
});

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => {
        scan(document);
        observer.observe(document.documentElement, {childList: true, subtree: true});
    });
} else {
    scan(document);
    observer.observe(document.documentElement, {childList: true, subtree: true});
}
