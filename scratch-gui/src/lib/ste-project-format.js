/*
 * .star —— Start Editor 自有项目格式
 * ---------------------------------------------------------------------------
 * 目标：装得下同样的东西，但加载时少干几件事。
 *
 * 容器仍是 ZIP。选 ZIP 不是为了省事，而是让「.star 能不能被现有导入流程读懂」
 * 这件事变成零成本：scratch-vm 的 sb3 反序列化本来就是「读 project.json +
 * 按文件名取资源」，只要文件名对得上，它连后缀都不看。
 *
 * 和 .sb3 的实际差别只有三处：
 *   1. project.json 压到 6 级（sb3 是 3 级）——它通常是包里最大的纯文本；
 *   2. 资源一律 STORE 直存。png / jpg / mp3 本身已经压过，再 deflate 只会
 *      多耗 CPU 和内存（解压时至少要在内存里摊开一份完整字节）；
 *   3. 额外放一份 star.json 清单：格式版本、编辑器版本、每个资源的名字与字节数。
 *      导入侧可以先读它拿到全貌，不必自己扫一遍 ZIP 目录。
 *
 * 所以它现在是「更省的封装」，不是另一套序列化：稳定、可回退、不引入新的
 * 反序列化风险。真要做到「按需解压资产」，得给 VM 写一条流式导入路径，
 * 那是下一步的事——清单里的 assets 表就是为此留的接口。
 */

import {STE_VERSION} from './ste-version';

const STAR_FORMAT = 'start-editor/star';
const STAR_VERSION = 1;
const EDITOR_VERSION = STE_VERSION;
const STAR_MANIFEST = 'star.json';
const PROJECT_JSON = 'project.json';

const textEncoder = new TextEncoder();

const collectEntries = vm => {
    // saveProjectSb3DontZip 直接把 VM 内部的字节交出来，不经过 zip 打包，
    // 也不会复制一份（除了 project.json），正好省一次全量拷贝。
    const files = vm.saveProjectSb3DontZip();
    const assets = [];
    for (const [name, bytes] of Object.entries(files)) {
        if (name === PROJECT_JSON) continue;
        assets.push({name, size: bytes.byteLength});
    }
    assets.sort((a, b) => (a.name < b.name ? -1 : 1));
    return {projectBytes: files[PROJECT_JSON], assets, files};
};

/**
 * 把项目保存成 .star。
 * @param {object} vm scratch-vm 实例
 * @returns {Promise<Blob>} .star 文件
 */
const saveProjectAsStar = async vm => {
    const {projectBytes, assets, files} = collectEntries(vm);
    const {default: JSZip} = await import('jszip');

    const zip = new JSZip();

    // 资源：STORE 直存，导入时不需要解压
    for (const asset of assets) {
        zip.file(asset.name, files[asset.name], {compression: 'STORE'});
    }

    const manifest = {
        format: STAR_FORMAT,
        version: STAR_VERSION,
        editor: EDITOR_VERSION,
        createdAt: new Date().toISOString(),
        project: {name: PROJECT_JSON, size: projectBytes.byteLength},
        assets
    };

    zip.file(STAR_MANIFEST, textEncoder.encode(JSON.stringify(manifest)), {
        compression: 'DEFLATE',
        compressionOptions: {level: 6}
    });
    zip.file(PROJECT_JSON, projectBytes, {
        compression: 'DEFLATE',
        compressionOptions: {level: 6}
    });

    return zip.generateAsync({
        type: 'blob',
        mimeType: 'application/x.start-editor.project',
        compression: 'STORE'
    });
};

/**
 * .rj：RemixWarp 作品。手上没有它的真实样本，最稳的做法是按 sb3 结构原样打包
 * 再换后缀——万一它的格式就是 sb3 变体，这样能直接读；万一不是，也不会像
 * 「凭空编一套字段」那样把项目写坏。
 * @param {Function} saveSb3 已有的 sb3 保存函数
 * @returns {Promise<Blob>} .rj 文件
 */
const saveProjectAsRj = async saveSb3 => {
    const blob = await saveSb3();
    return blob.slice(0, blob.size, 'application/octet-stream');
};

export {
    STAR_FORMAT,
    STAR_MANIFEST,
    saveProjectAsStar,
    saveProjectAsRj
};
