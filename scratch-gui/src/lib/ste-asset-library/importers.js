/*
   JSZip 只在真正导入 / 导出时才需要，所以在这里按需加载：
   编辑器首屏不必为它付解析成本。
*/
let jsZipPromise = null;
const getJSZip = () => {
    if (!jsZipPromise) {
        jsZipPromise = import(/* webpackChunkName: "ste-asset-zip" */ '@turbowarp/jszip')
            .then(module => module.default || module);
    }
    return jsZipPromise;
};

/*
   素材解析
   ---------------------------------------------------------------------------
   输入是用户挑的文件夹 / ZIP，输出是能直接进索引库的条目：
     - .sprite3            一个角色
     - .sb3                展开成里面每一个角色（舞台不算）
     - .png/.svg/.jpg...   一张图
     - .wav/.mp3           一段音
   ZIP 里套角色、套图片也认；__MACOSX 与点开头的垃圾文件直接跳过。
*/

const IMAGE_EXTS = ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'svg'];
const SPRITE_EXTS = ['sprite3'];
const PROJECT_EXTS = ['sb3'];
const SOUND_EXTS = ['wav', 'mp3', 'ogg'];

const MIME_BY_EXT = {
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    webp: 'image/webp',
    gif: 'image/gif',
    bmp: 'image/bmp',
    svg: 'image/svg+xml',
    wav: 'audio/wav',
    mp3: 'audio/mpeg',
    ogg: 'audio/ogg',
    sprite3: 'application/x-scratch3-sprite',
    sb3: 'application/x-scratch3-project'
};

const extOf = name => {
    const match = /\.([a-z0-9]+)$/i.exec(name || '');
    return match ? match[1].toLowerCase() : '';
};

/*
   缩略图为什么必须重新包一层 Blob
   ---------------------------------------------------------------------------
   JSZip 的 entry.async('blob') 给出的 Blob.type 是空字符串。PNG 还能靠浏览器
   嗅探显示，SVG 不行——<img> 必须拿到 image/svg+xml，否则直接判定为「图片损坏」。
   再加上 Scratch 的 SVG 经常只有 viewBox 没有 width/height，内在尺寸算不出来，
   即使类型对了也可能一片空白。所以这里统一：按扩展名/文件头定 MIME，给 SVG
   补上宽高，再交给 <img>。
*/

const sniffImageMime = bytes => {
    if (!bytes || !bytes.length) return '';
    const first = bytes[0];
    const second = bytes[1];
    if (first === 0x3c) return 'image/svg+xml'; // '<'
    if (first === 0x89 && second === 0x50) return 'image/png';
    if (first === 0xff && second === 0xd8) return 'image/jpeg';
    if (first === 0x47 && second === 0x49) return 'image/gif';
    if (first === 0x52 && second === 0x49) return 'image/webp';
    return '';
};

const ensureSvgSize = text => {
    const viewBox = /viewBox\s*=\s*["']([\d.\s,+-]+)["']/i.exec(text);
    let width = 480;
    let height = 360;
    if (viewBox) {
        const parts = viewBox[1].trim().split(/[\s,]+/).map(Number);
        if (parts.length === 4 && parts[2] > 0 && parts[3] > 0) {
            width = Math.round(parts[2]);
            height = Math.round(parts[3]);
        }
    }
    return text.replace(/<svg\b([^>]*)>/i, (whole, attrs) => {
        let next = attrs;
        if (!/\bwidth\s*=/i.test(next)) next += ` width="${width}"`;
        if (!/\bheight\s*=/i.test(next)) next += ` height="${height}"`;
        return `<svg${next}>`;
    });
};

const typedImageBlob = (bytes, name) => {
    const ext = extOf(name);
    let mime = MIME_BY_EXT[ext] || sniffImageMime(bytes);
    if (mime === 'image/svg+xml') {
        let text;
        try {
            text = new TextDecoder('utf-8').decode(bytes);
        } catch (err) {
            text = '';
        }
        return new Blob([text ? ensureSvgSize(text) : bytes], {type: 'image/svg+xml'});
    }
    return new Blob([bytes], {type: mime || 'application/octet-stream'});
};

// 旧版本存下来的缩略图 type 是空的，打开素材库时顺手修一遍
const repairThumb = async blob => {
    if (!blob) return null;
    if (blob.type && blob.type.indexOf('image/') === 0) return blob;
    const bytes = new Uint8Array(await blob.arrayBuffer());
    return typedImageBlob(bytes, '');
};

const kindOf = ext => {
    if (SPRITE_EXTS.includes(ext)) return 'sprite';
    if (PROJECT_EXTS.includes(ext)) return 'project';
    if (IMAGE_EXTS.includes(ext)) return 'image';
    if (SOUND_EXTS.includes(ext)) return 'sound';
    return null;
};

const uid = () => `a${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;

const isJunk = name => {
    if (!name) return true;
    if (name.startsWith('__MACOSX/')) return true;
    const base = name.split('/').pop();
    return base.startsWith('.');
};

const escapeRe = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// 素材在 zip 里可能带目录，按文件名兜底找一次
const findEntry = (zip, name) => {
    if (!name) return null;
    const direct = zip.file(name);
    if (direct) return direct;
    const base = name.split('/').pop();
    const found = zip.file(new RegExp(`(^|/)${escapeRe(base)}$`));
    return Array.isArray(found) ? found[0] : null;
};

const folderOf = pathName => {
    const parts = String(pathName || '').split('/');
    parts.pop();
    return parts.join('/');
};

const leafItem = ({name, blob, pathName, kind}) => {
    const ext = extOf(name);
    const base = name.replace(/\.[^.]+$/, '');
    return {
        id: uid(),
        name: base || name,
        fileName: name,
        kind,
        ext,
        mime: MIME_BY_EXT[ext] || blob.type || 'application/octet-stream',
        size: blob.size,
        folder: folderOf(pathName),
        blob,
        thumbBlob: kind === 'image' ? blob : null,
        meta: {},
        addedAt: Date.now()
    };
};

const readSpriteData = async (zip, fallbackName, pathName) => {
    const jsonEntry = zip.file('sprite.json');
    if (!jsonEntry) return null;
    let json;
    try {
        json = JSON.parse(await jsonEntry.async('string'));
    } catch (err) {
        return null;
    }
    const blob = await zip.generateAsync({type: 'blob', compression: 'STORE'});
    const firstCostume = (json.costumes || [])[0];
    let thumbBlob = null;
    if (firstCostume) {
        const entry = findEntry(zip, firstCostume.md5ext || `${firstCostume.assetId}.${firstCostume.dataFormat}`);
        if (entry) {
            try {
                thumbBlob = typedImageBlob(await entry.async('uint8array'), entry.name);
            } catch (err) {
                thumbBlob = null;
            }
        }
    }
    return {
        id: uid(),
        name: json.name || fallbackName.replace(/\.[^.]+$/, ''),
        fileName: fallbackName,
        kind: 'sprite',
        ext: 'sprite3',
        mime: MIME_BY_EXT.sprite3,
        size: blob.size,
        folder: folderOf(pathName),
        blob,
        thumbBlob,
        meta: {
            costumes: (json.costumes || []).length,
            sounds: (json.sounds || []).length
        },
        addedAt: Date.now()
    };
};

// .sb3 里每个非舞台 target 单独打成一个 sprite3 包，这样「ZIP 里的全部角色」都变成条目
const explodeProject = async (zip, fileName, pathName) => {
    const JSZip = await getJSZip();
    const projectEntry = zip.file('project.json');
    if (!projectEntry) return [];
    let project;
    try {
        project = JSON.parse(await projectEntry.async('string'));
    } catch (err) {
        return [];
    }
    const targets = (project.targets || []).filter(target => !target.isStage);
    const items = [];
    for (const target of targets) {
        const spriteZip = new JSZip();
        spriteZip.file('sprite.json', JSON.stringify(target));
        let thumbBlob = null;
        const assets = [...(target.costumes || []), ...(target.sounds || [])];
        for (const asset of assets) {
            const assetName = asset.md5ext || `${asset.assetId}.${asset.dataFormat}`;
            const entry = findEntry(zip, assetName);
            if (!entry) continue;
            try {
                const bytes = await entry.async('uint8array');
                spriteZip.file(assetName, bytes);
            } catch (err) {
                // 单个素材读坏了不影响其它素材
            }
        }
        const firstCostume = (target.costumes || [])[0];
        if (firstCostume) {
            const costumeName = firstCostume.md5ext ||
                `${firstCostume.assetId}.${firstCostume.dataFormat}`;
            const entry = findEntry(zip, costumeName);
            if (entry) {
                try {
                    thumbBlob = typedImageBlob(await entry.async('uint8array'), entry.name);
                } catch (err) {
                    thumbBlob = null;
                }
            }
        }
        const blob = await spriteZip.generateAsync({type: 'blob', compression: 'STORE'});
        items.push({
            id: uid(),
            name: target.name || '角色',
            fileName: `${target.name || 'sprite'}.sprite3`,
            kind: 'sprite',
            ext: 'sprite3',
            mime: MIME_BY_EXT.sprite3,
            size: blob.size,
            folder: folderOf(pathName) || fileName.replace(/\.sb3$/i, ''),
            blob,
            thumbBlob,
            meta: {
                costumes: (target.costumes || []).length,
                sounds: (target.sounds || []).length
            },
            addedAt: Date.now()
        });
    }
    return items;
};

const itemsFromZip = async (zip, zipName, pathName, depth = 0) => {
    const JSZip = await getJSZip();
    const items = [];
    const entries = Object.values(zip.files).filter(entry => !entry.dir && !isJunk(entry.name));
    // 角色工程包优先整体识别，避免把里面的 costume 当成散图拆出来
    if (zip.file('sprite.json')) {
        const sprite = await readSpriteData(zip, zipName, pathName);
        if (sprite) return [sprite];
    }
    if (zip.file('project.json')) {
        return explodeProject(zip, zipName, pathName);
    }
    for (const entry of entries) {
        if (depth > 2) break;
        const ext = extOf(entry.name);
        const kind = kindOf(ext);
        const name = entry.name.split('/').pop();
        if (kind === 'project') {
            try {
                const inner = await JSZip.loadAsync(await entry.async('uint8array'));
                items.push(...await itemsFromZip(inner, name, entry.name, depth + 1));
            } catch (err) {
                // 损坏的 sb3 跳过
            }
            continue;
        }
        if (kind === 'sprite') {
            try {
                const inner = await JSZip.loadAsync(await entry.async('uint8array'));
                const sprite = await readSpriteData(inner, name, entry.name);
                if (sprite) items.push(sprite);
            } catch (err) {
                // 不是合法 sprite3，跳过
            }
            continue;
        }
        if (kind === 'image' || kind === 'sound') {
            try {
                items.push(leafItem({name, blob: await entry.async('blob'), pathName: entry.name, kind}));
            } catch (err) {
                // 读不出来的条目跳过
            }
        }
    }
    return items;
};

/*
   files: 输入框 / 拖拽给的 File 列表（文件夹会带 webkitRelativePath）
   onProgress(done, total, name)
*/
const buildItemsFromFiles = async (files, onProgress) => {
    const list = Array.from(files || []);
    const items = [];
    const JSZip = list.some(file => /\.(zip|sb3|sprite3)$/i.test(file.name)) ? await getJSZip() : null;
    for (let i = 0; i < list.length; i++) {
        const file = list[i];
        const pathName = file.webkitRelativePath || file.name;
        const ext = extOf(file.name);
        const kind = kindOf(ext);
        if (onProgress) onProgress(i + 1, list.length, file.name);
        if (ext === 'zip') {
            try {
                const zip = await JSZip.loadAsync(file);
                items.push(...await itemsFromZip(zip, file.name, pathName));
            } catch (err) {
                // 不是合法 zip
            }
            continue;
        }
        if (kind === 'project') {
            try {
                const zip = await JSZip.loadAsync(file);
                items.push(...await explodeProject(zip, file.name, pathName));
            } catch (err) {
                // 不是合法 sb3
            }
            continue;
        }
        if (kind === 'sprite') {
            try {
                const zip = await JSZip.loadAsync(file);
                const sprite = await readSpriteData(zip, file.name, pathName);
                if (sprite) items.push(sprite);
            } catch (err) {
                // 不是合法 sprite3
            }
            continue;
        }
        if (kind === 'image' || kind === 'sound') {
            items.push(leafItem({name: file.name, blob: file, pathName, kind}));
        }
    }
    return items;
};

export {
    buildItemsFromFiles,
    getJSZip,
    repairThumb,
    typedImageBlob,
    extOf,
    kindOf,
    MIME_BY_EXT,
    IMAGE_EXTS,
    SPRITE_EXTS,
    PROJECT_EXTS,
    SOUND_EXTS
};
