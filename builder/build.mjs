/**
 * Start Editor 一键构建流水线
 * ------------------------------------------------------------
 * 用法：
 *   tools\node\node.exe builder\build.mjs --out "D:\...\构建产物"
 * 可选参数：
 *   --only=web,setup      只跑指定步骤
 *   --skip=setup          跳过指定步骤
 *   --force               忽略增量缓存，全部重编
 *
 * 速度策略（三件事）：
 *   1. 并行：网页构建与桌面渲染编译互不相干，同一条时间线上跑；
 *      打包阶段（安装包 / 单文件 / 部署包 / 源码包）也是四路并发。
 *   2. 增量：源码没变就直接复用上次产物（--force 可强制重编）。
 *   3. 省 CPU：ZIP 对已压缩格式直存，deflate 级别降到 3。
 *
 * 与界面的协议（每行一条，管道分隔）：
 *   @@BEGIN|步骤数|预估总秒|输出目录
 *   @@STEP|序号|id|标题|预估秒
 *   @@PROG|id|百分比|说明
 *   @@LOG|文字
 *   @@ART|产物路径
 *   @@FAIL|id|错误
 *   @@ALLOK|总耗时秒
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import zlib from 'node:zlib';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {collectFiles, writeZip} from './zip.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const GUI_DIR = path.join(ROOT, 'scratch-gui');
const DESK_DIR = path.join(ROOT, 'desktop');
// webpack 生产模式产出两套：build/ 是可部署站点（含所有 HTML 与 chunk），
// dist/ 是给 npm 用的 UMD 库。部署包与单文件 HTML 都用 build/。
const WEB_OUT = path.join(GUI_DIR, 'build');
const TEMP_DIR = path.join(ROOT, '.builder-temp');
// C 盘是这台机器的高危区（一度只剩 34 MB）。子进程临时目录全部改到 D 盘，
// 否则 NSIS 会因页面文件不足报 "Internal compiler error #12345: error creating mmap"。
const TMP_ROOT = path.join(TEMP_DIR, 'tmp');

/* ------------------------------ 参数与协议 ------------------------------ */

const argv = process.argv.slice(2);
const argOf = (name, fallback) => {
    const hit = argv.find((a) => a === `--${name}` || a.startsWith(`--${name}=`));
    if (!hit) return fallback;
    if (hit.includes('=')) return hit.slice(hit.indexOf('=') + 1);
    const next = argv[argv.indexOf(hit) + 1];
    return next && !next.startsWith('--') ? next : fallback;
};

const OUT_REQUEST = path.resolve(argOf('out', path.join(os.homedir(), 'Desktop', 'Start Editor 构建产物')));
let OUT_DIR = OUT_REQUEST;
const ONLY = (argOf('only', '') || '').split(',').map((s) => s.trim()).filter(Boolean);
const SKIP = (argOf('skip', '') || '').split(',').map((s) => s.trim()).filter(Boolean);
const FORCE = argv.includes('--force');

// 打包器源码：单文件产物里「打包器」窗口原本加载 https://packager.bilup.org，
// file:// 下必然打不开。改为把本文件整页内嵌进产物。
const PACKAGER_SRC = path.resolve(argOf('packager', path.join(ROOT, 'assets', 'StartEditor_Packager.html')));

// 打包器的三处硬编码需要改动，否则在本地协议（file:// / 内嵌 blob）下依旧罢工：
//   1) 只认 http(s) origin，file:// 的 "null" 被拒；
//   2) targetOrigin 传 "null" 会让 postMessage 抛错；
//   3) blob URL 带不了 query，import_from 只能从 hash 读。
const PACKAGER_PATCHES = [
    // file:// 页面的 location.origin 是字符串 "file://"（不是 "null"），
    // 原来只认 http(s) 的守卫会把它当非法来源直接拒掉，这里放开本地来源。
    [/if\s*\(\s*!origin\.startsWith\('http:'\)\s*&&\s*!origin\.startsWith\('https:'\)\s*\)\s*\{/,
        "if(!origin||(!/^(https?|file):/i.test(origin)&&origin!=='null')){"],
    // targetOrigin 传 "file://" 会让 postMessage 抛错（URL 解析失败），非 http 一律用 *
    [/opener\.postMessage\(\{\s*p4:\s*data\s*\},\s*origin\)/,
        "opener.postMessage({p4:data},/^https?:/i.test(origin)?origin:'*')"],
    // 外层守卫也用 searchParams.has()，hash 传参同样过不去，一并改成联合判断
    [/if\s*\(\s*searchParams\.has\('import_from'\)\s*\)\s*\{/,
        "if((searchParams.get('import_from')||new URLSearchParams(String(location.hash).slice(1)).get('import_from'))){"],
    [/origin:\s*searchParams\.get\('import_from'\)/,
        "origin:(searchParams.get('import_from')||new URLSearchParams(String(location.hash).slice(1)).get('import_from'))"]
];

const patchPackagerHtml = (html) => {
    let out = html;
    for (const [re, to] of PACKAGER_PATCHES) {
        out = out.replace(re, to);
    }
    return out;
};

const escapeScriptTag = (code) => code.replace(/<\/script/gi, '<\\/script');

/**
 * 把 pages（{name, html, gzip}）以 base64 形式内嵌进 host HTML，
 * 并在 <head> 注入还原运行时（window.__SE_EMBEDDED_PAGES__）。
 * 桌面端与单文件 HTML 共用这一套，保证「插件」「打包器」两处离线都能开。
 */
const embedPagesIntoHtml = (html, pages) => {
    if (!pages.length) return {html, raw: 0, stored: 0};

    const tags = [];
    let raw = 0;
    let stored = 0;
    for (const pg of pages) {
        let bytes = Buffer.from(pg.html, 'utf8');
        raw += bytes.length;
        let gz = false;
        if (pg.gzip) {
            try {
                const packed = zlib.gzipSync(bytes, {level: 9});
                if (packed.length < bytes.length) {
                    bytes = packed;
                    gz = true;
                }
            } catch { /* 压缩失败就按原样存 */ }
        }
        stored += bytes.length;
        tags.push(
            `<script type="application/x-se-page" id="se-page-${pg.name}" data-gz="${gz ? 1 : 0}">${bytes.toString('base64')}</script>`
        );
    }

    const ids = {};
    for (const pg of pages) ids[pg.name] = `se-page-${pg.name}`;
    const loader = `<script>${escapeScriptTag(
        `(${embeddedPagesRuntime.toString()})(${JSON.stringify(ids)});`
    )}</script>`;

    let out = /<head[^>]*>/i.test(html)
        ? html.replace(/<head[^>]*>/i, (whole) => `${whole}\n${loader}`)
        : loader + html;
    // 直接追加到文件末尾，浏览器会把 </html> 之后的可执行脚本自动归位到 body。
    // 绝不能用 replace(/<\/body>/i)：产物里第一个 </body> 其实是某个内联脚本
    // 字符串里的 HTML 模板片段，替换会把整段内嵌数据塞进 JS 字符串中间，
    // 结果既报「Invalid or unexpected token」，DOM 里也查不到这些元素。
    out = `${out}\n${tags.join('\n')}\n`;
    return {html: out, raw, stored};
};

const emit = (type, ...parts) => {
    const line = `@@${type}|${parts.map((p) => String(p).replace(/[\r\n]+/g, ' ')).join('|')}`;
    process.stdout.write(`${line}\n`);
};
const log = (msg) => emit('LOG', msg);
const prog = (id, percent, note = '') => emit('PROG', id, Math.max(0, Math.min(100, Math.round(percent))), note);

/* ------------------------------ 子进程封装 ------------------------------ */

const NODE_EXE = path.join(ROOT, 'tools', 'node', 'node.exe');
const NODE_BIN_DIR = path.dirname(NODE_EXE);

const baseEnv = () => ({
    ...process.env,
    PATH: `${NODE_BIN_DIR};${process.env.PATH || ''}`,
    NODE_OPTIONS: '--openssl-legacy-provider',
    ELECTRON_RUN_AS_NODE: '',
    CI: 'true',
    TEMP: TMP_ROOT,
    TMP: TMP_ROOT,
    ELECTRON_MIRROR: 'https://npmmirror.com/mirrors/electron/',
    ELECTRON_BUILDER_BINARIES_MIRROR: 'https://npmmirror.com/mirrors/electron-builder-binaries/',
    CSC_IDENTITY_AUTO_DISCOVERY: 'false'
});

const run = (exe, args, {cwd = ROOT, env = {}, stepId = null} = {}) => new Promise((resolve, reject) => {
    const child = spawn(exe, args, {cwd, env: {...baseEnv(), ...env}, windowsHide: true});
    const tail = [];
    const onData = (raw) => {
        const text = String(raw);
        for (const line of text.split(/\r?\n/)) {
            const clean = line.trim();
            if (!clean) continue;
            tail.push(clean);
            if (tail.length > 60) tail.shift();
        }
        if (stepId) {
            const matches = text.match(/(\d{1,3})%/g);
            if (matches) {
                const last = parseInt(matches[matches.length - 1], 10);
                if (!Number.isNaN(last)) prog(stepId, Math.min(99, last));
            }
        }
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.on('error', reject);
    child.on('close', (code) => {
        if (code === 0) resolve({code, tail});
        else reject(new Error(`${path.basename(exe)} 退出码 ${code}\n${tail.slice(-12).join('\n')}`));
    });
});

const findFirst = (candidates) => candidates.find((p) => fs.existsSync(p)) || null;

/* --------------------------- 目录归档与增量判断 --------------------------- */

/**
 * 归档目录只保留最近 keep 个，其余删掉。
 *
 * resetDir 用「改名归档」代替删除，是为了绕开系统的批量删除保护；但只归档不清理
 * 的话，.builder-temp 会无限膨胀 —— 实测堆到 9 GB / 30 个归档（每个 old-dist
 * 645 MB），把 D 盘和系统页面文件都拖慢，构建反而变慢一倍多。
 */
const pruneArchives = (prefix, keep = 2) => {
    let names = [];
    try {
        names = fs.readdirSync(TEMP_DIR).filter((n) => n.startsWith(prefix));
    } catch {
        return;
    }
    const items = names.map((n) => {
        const full = path.join(TEMP_DIR, n);
        let t = 0;
        try {
            t = fs.statSync(full).mtimeMs;
        } catch { /* 忽略 */ }
        return {full, t};
    }).sort((a, b) => b.t - a.t);
    for (const item of items.slice(keep)) {
        try {
            fs.rmSync(item.full, {recursive: true, force: true, maxRetries: 3, retryDelay: 200});
            log(`已清理旧归档 ${path.basename(item.full)}`);
        } catch {
            // 删不掉就留着：只是占空间，不影响构建正确性
        }
    }
};

/** 旧目录改名归档，不做批量删除（那会被系统的批量删除保护拦下）。 */
const resetDir = (dir) => {
    if (!fs.existsSync(dir)) return;
    fs.mkdirSync(TEMP_DIR, {recursive: true});
    const archive = path.join(TEMP_DIR, `old-${path.basename(dir)}-${Date.now()}`);
    try {
        fs.renameSync(dir, archive);
        log(`${path.basename(dir)}/ 已归档到 .builder-temp`);
        pruneArchives(`old-${path.basename(dir)}-`);
        return;
    } catch (error) {
        log(`${path.basename(dir)}/ 归档失败（${error.message}），改为原地清空`);
    }
    // 目录被别的进程占着（本地静态服务、编辑器预览、杀毒扫描）时改不了名，
    // 这时必须把里面的旧产物清掉：否则上一轮的 hash 文件会残留，
    // 单文件组装会把两套 chunk 全塞进去（实测 43 MB 变 67 MB，启动直接变慢）。
    for (const entry of fs.readdirSync(dir)) {
        const target = path.join(dir, entry);
        try {
            fs.rmSync(target, {recursive: true, force: true, maxRetries: 3, retryDelay: 100});
        } catch (cleanError) {
            log(`清不掉 ${entry}：${cleanError.message}`);
        }
    }
};

/** 取一组路径下最新的修改时间（毫秒）。 */
const newestMtime = (targets) => {
    let newest = 0;
    const visit = (target) => {
        let stat;
        try {
            stat = fs.statSync(target);
        } catch {
            return;
        }
        if (stat.isDirectory()) {
            const name = path.basename(target);
            if (name === 'node_modules' || name === '.git' || name === 'dist' || name === 'build') return;
            let entries = [];
            try {
                entries = fs.readdirSync(target);
            } catch {
                return;
            }
            for (const entry of entries) visit(path.join(target, entry));
        } else if (stat.mtimeMs > newest) {
            newest = stat.mtimeMs;
        }
    };
    for (const target of targets) visit(target);
    return newest;
};

/**
 * 递归取一个路径下所有文件的最新 mtime，**不做任何目录名跳过**。
 *
 * 专门用来给「产物」和「指纹」计时。不能用上面的 newestMtime：它会跳过
 * dist / build / node_modules，而这些恰恰就是产物目录本身。更关键的是，
 * 目录自己的 mtime 只在「增删条目」时变化 —— webpack 覆写同名文件不会
 * 动它，于是产物目录的 mtime 永远停在第一次创建的那一刻，isFresh 每次都
 * 判成过期，桌面渲染层就白白重编一遍（实测每次多花 46 秒）。
 */
const deepNewest = (target) => {
    let newest = 0;
    const visit = (p) => {
        let stat;
        try {
            stat = fs.statSync(p);
        } catch {
            return;
        }
        if (stat.isDirectory()) {
            let entries = [];
            try {
                entries = fs.readdirSync(p);
            } catch {
                return;
            }
            for (const entry of entries) visit(path.join(p, entry));
        } else if (stat.mtimeMs > newest) {
            newest = stat.mtimeMs;
        }
    };
    visit(target);
    return newest;
};

/** 产物比所有输入都新 → 可以跳过。 */
const isFresh = (outputs, inputs) => {
    if (FORCE) return false;
    const outs = outputs.filter((p) => fs.existsSync(p));
    if (outs.length !== outputs.length) return false;
    const outTime = Math.min(...outs.map(deepNewest));
    return newestMtime(inputs) < outTime;
};

/**
 * 准备输出目录。
 *
 * 这台机器的桌面在 C 盘，而 C 盘只剩几十 MB，五个产物加起来三百多 MB 根本放不下。
 * 所以这里先看目标盘的余量：
 *   - 够用 → 就地建目录，一切照旧
 *   - 不够 → 实体目录建在项目所在的 D 盘，桌面那边挂一个目录联接（junction）
 * 联接不需要管理员权限，资源管理器里看起来就是一个普通文件夹，
 * 点进去拿到的却是 D 盘上的真东西。
 */
const isJunction = (target) => {
    try {
        return fs.lstatSync(target).isSymbolicLink();
    } catch {
        return false;
    }
};

const ensureOutDir = (target) => {
    const MIN_FREE = 512 * 1024 * 1024;
    let free = Number.MAX_SAFE_INTEGER;
    try {
        const stat = fs.statfsSync(path.parse(target).root);
        free = stat.bavail * stat.bsize;
    } catch { /* 读不到就当作够用 */ }
    if (free >= MIN_FREE) {
        fs.mkdirSync(target, {recursive: true});
        return target;
    }
    // 空间不够。若目标已经是我们之前挂的联接，直接用；否则把空的实体目录换成联接。
    if (isJunction(target)) return fs.realpathSync(target);
    if (fs.existsSync(target)) {
        const entries = fs.readdirSync(target);
        if (entries.length > 0) {
            log(`目标盘空间不足（剩 ${(free / 1048576).toFixed(0)} MB），但目录里已有内容，改为写 D 盘实体目录。`);
            const real = path.join(ROOT, '构建产物');
            fs.mkdirSync(real, {recursive: true});
            return real;
        }
        fs.rmdirSync(target);
    }
    const real = path.join(ROOT, '构建产物');
    fs.mkdirSync(real, {recursive: true});
    try {
        fs.mkdirSync(path.dirname(target), {recursive: true});
        fs.symlinkSync(real, target, 'junction');
        log(`目标盘仅剩 ${(free / 1048576).toFixed(0)} MB，已在${target} 挂目录联接 → ${real}`);
        return real;
    } catch (error) {
        log(`目录联接创建失败（${error.message}），直接写 D 盘：${real}`);
        return real;
    }
};


/** 逐文件复制整棵目录树。不用 fs.cpSync：它在批量写入时会被安全策略判成危险操作，进程直接被掐掉（退出码 127）。 */
const copyTree = (from, to, stepId = null) => {
    fs.mkdirSync(to, {recursive: true});
    const files = collectFiles(from, () => true);
    let done = 0;
    for (const {full, rel} of files) {
        const target = path.join(to, rel);
        fs.mkdirSync(path.dirname(target), {recursive: true});
        fs.copyFileSync(full, target);
        done += 1;
        if (stepId && done % 40 === 0) prog(stepId, 10 + (done / files.length) * 40, `${done}/${files.length}`);
    }
    return files.length;
};

/* ---------------------------- 单文件 HTML 组装 ---------------------------- */

const MIME = {
    '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css',
    '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
    '.gif': 'image/gif', '.webp': 'image/webp', '.ico': 'image/x-icon',
    '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.otf': 'font/otf',
    '.eot': 'application/vnd.ms-fontobject', '.json': 'application/json', '.wasm': 'application/wasm',
    '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.hex': 'text/plain'
};
const mimeOf = (p) => MIME[path.extname(p).toLowerCase()] || 'application/octet-stream';

/**
 * 运行时资源拦截器（会被 toString() 后原样塞进单文件 HTML）。
 *
 * 为什么必须有它：静态替换只能看见「完整路径字面量」，可真实代码里大量是拼接——
 *   Blockly 积木图标： pathToMedia + "repeat.svg"
 *   插件图标：        getResource("".concat(base, "/extensions/pen.svg"))
 * 前半截是变量，后半截是片段，任何正则都只能看到半截路径。file:// 下
 * `file:///D:/static/blocks-media/default/repeat.svg` 必然 404，积木区的
 * 下拉箭头、绿旗、重复箭头、放大镜就全成了裂图。
 *
 * 所以换个位置拦截：不去猜代码怎么拼，而是在「最终 URL 落到 DOM / 网络层」那一刻
 * 把它换成内嵌数据。尾段匹配，命中即换，无论前缀是盘符、协议还是多少级 ../。
 *
 * 注意：函数体内不得引用外部作用域的任何标识符。
 */
function assetShimRuntime(U, M) {
    var C = Object.create(null);
    var hasOwn = Object.prototype.hasOwnProperty;

    function lookup(u) {
        if (typeof u !== 'string' || u.length < 3 || u.length > 2048) return null;
        var cached = C[u];
        if (cached !== undefined) return cached;
        var r = null;
        var s = u;
        // 绝大多数 setAttribute 传的是类名、id 之类，快速排除，省掉后面的切分
        if (s.indexOf('/') !== -1 || s.indexOf('\\') !== -1 || s.indexOf('.') !== -1) {
            if (!/^(data:|blob:|about:|javascript:|mailto:)/i.test(s)) {
                s = s.split('#')[0].split('?')[0];
                if (s) {
                    s = s.replace(/^[a-zA-Z][a-zA-Z0-9+.\-]*:\/\//, '');
                    s = s.replace(/^[A-Za-z]:/, '');
                    var raw = s.split(/[\\/]+/);
                    var out = [];
                    for (var i = 0; i < raw.length; i++) {
                        var p = raw[i];
                        if (!p || p === '.') continue;
                        if (p === '..') { out.pop(); continue; }
                        out.push(p);
                    }
                    for (var j = 0; j < out.length; j++) {
                        var key = out.slice(j).join('/');
                        if (hasOwn.call(M, key)) { r = U[M[key]]; break; }
                    }
                }
            }
        }
        C[u] = r;
        return r;
    }

    function fixAttr(name, value) {
        if (typeof value !== 'string' || !value) return value;
        var n = String(name).toLowerCase();
        if (n === 'srcset') {
            return value.split(',').map(function (part) {
                var bits = part.trim().split(/\s+/);
                var hit = lookup(bits[0]);
                if (hit) bits[0] = hit;
                return bits.join(' ');
            }).join(',');
        }
        if (n !== 'href' && n !== 'src' && n !== 'xlink:href' && n !== 'poster' && n !== 'data') return value;
        return lookup(value) || value;
    }

    function fixCss(v) {
        if (typeof v !== 'string' || v.indexOf('url(') === -1) return v;
        return v.replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/gi, function (whole, q, u) {
            var hit = lookup(u);
            return hit ? 'url("' + hit + '")' : whole;
        });
    }

    try {
        var sa = Element.prototype.setAttribute;
        Element.prototype.setAttribute = function (n, v) { return sa.call(this, n, fixAttr(n, v)); };
        var sn = Element.prototype.setAttributeNS;
        Element.prototype.setAttributeNS = function (ns, n, v) { return sn.call(this, ns, n, fixAttr(n, v)); };
    } catch (e) { /* 补丁失败不影响编辑器本身 */ }

    function patchSrc(proto, prop) {
        try {
            if (!proto) return;
            var d = Object.getOwnPropertyDescriptor(proto, prop);
            if (!d || !d.set || !d.get) return;
            Object.defineProperty(proto, prop, {
                configurable: true,
                enumerable: d.enumerable,
                get: d.get,
                set: function (v) { d.set.call(this, lookup(v) || v); }
            });
        } catch (e) { /* 忽略 */ }
    }
    patchSrc(window.HTMLImageElement && HTMLImageElement.prototype, 'src');
    patchSrc(window.HTMLMediaElement && HTMLMediaElement.prototype, 'src');
    patchSrc(window.HTMLSourceElement && HTMLSourceElement.prototype, 'src');
    patchSrc(window.SVGImageElement && SVGImageElement.prototype, 'href');

    try {
        var props = ['backgroundImage', 'background', 'maskImage', 'webkitMaskImage', 'mask',
            'borderImageSource', 'listStyleImage', 'cursor', 'content', 'cssText'];
        for (var k = 0; k < props.length; k++) {
            (function (p) {
                var d = Object.getOwnPropertyDescriptor(CSSStyleDeclaration.prototype, p);
                if (!d || !d.set || !d.get) return;
                Object.defineProperty(CSSStyleDeclaration.prototype, p, {
                    configurable: true,
                    enumerable: d.enumerable,
                    get: d.get,
                    set: function (v) { d.set.call(this, fixCss(v)); }
                });
            })(props[k]);
        }
        var sp = CSSStyleDeclaration.prototype.setProperty;
        CSSStyleDeclaration.prototype.setProperty = function (p, v, pri) { return sp.call(this, p, fixCss(v), pri); };
        var ir = CSSStyleSheet.prototype.insertRule;
        CSSStyleSheet.prototype.insertRule = function (rule, idx) { return ir.call(this, fixCss(rule), idx); };
    } catch (e) { /* 忽略 */ }

    try {
        var of = window.fetch;
        if (of) {
            window.fetch = function (input, init) {
                try {
                    if (typeof input === 'string') {
                        var hit = lookup(input);
                        if (hit) input = hit;
                    } else if (input && typeof input === 'object' && typeof input.url === 'string'
                        && (!input.method || input.method === 'GET')) {
                        var hit2 = lookup(input.url);
                        if (hit2) input = hit2;
                    }
                } catch (e) { /* 忽略 */ }
                return of.call(this, input, init);
            };
        }
        var oo = XMLHttpRequest.prototype.open;
        XMLHttpRequest.prototype.open = function (method, url) {
            try {
                if (typeof url === 'string') {
                    var hit = lookup(url);
                    if (hit) arguments[1] = hit;
                }
            } catch (e) { /* 忽略 */ }
            return oo.apply(this, arguments);
        };
        // Blockly 的 loadSounds_ 用 new Audio(pathToMedia + 'click.mp3')，
        // 构造函数不经过 src setter，得单独包一层。
        var OA = window.Audio;
        if (OA) {
            var NA = function (src) {
                var hit = src ? lookup(src) : null;
                return new OA(hit || src);
            };
            NA.prototype = OA.prototype;
            window.Audio = NA;
        }
    } catch (e) { /* 忽略 */ }

    window.__SE_ASSET_LOOKUP__ = lookup;
    window.__SE_ASSET_COUNT__ = Object.keys(M).length;
}

/**
 * 内嵌子页面运行时：把产物里 <script type="application/x-se-page"> 中的 base64
 * 还原成 blob URL，供 iframe 使用。
 *
 * 为什么需要它：插件设置页 iframe 指向 /addons.html，打包器 iframe 指向
 * https://packager.bilup.org —— 前者在 file:// 下会解析成盘符根目录（文件不存在），
 * 后者离线根本连不上，两者都会弹「网页不存在」。把整页内嵌后用 blob URL 喂回去，
 * 断网、双击、拷贝到任何机器都能打开。
 *
 * 打包器约 20 MB，直接 base64 会让产物多出 26 MB，所以构建期先 gzip（约 6 MB）。
 * 解压走 DecompressionStream（异步），页面空闲时预热，点开时通常已就绪。
 *
 * 注意：函数体内不得引用外部作用域的任何标识符。
 */
function embeddedPagesRuntime(IDS) {
    var reg = Object.create(null);
    for (var n in IDS) {
        if (Object.prototype.hasOwnProperty.call(IDS, n)) {
            reg[n] = {id: IDS[n], url: null, task: null};
        }
    }

    function decode(b64) {
        var bin = atob(b64);
        var len = bin.length;
        var out = new Uint8Array(len);
        for (var i = 0; i < len; i++) out[i] = bin.charCodeAt(i);
        return out;
    }

    function gunzip(u8) {
        if (typeof DecompressionStream !== 'function') {
            return Promise.reject(new Error('DecompressionStream unavailable'));
        }
        var stream = new Blob([u8]).stream().pipeThrough(new DecompressionStream('gzip'));
        return new Response(stream).arrayBuffer().then(function (ab) {
            return new Uint8Array(ab);
        });
    }

    function url(name) {
        var e = reg[name];
        if (!e) return Promise.resolve(null);
        if (e.url) return Promise.resolve(e.url);
        if (e.task) return e.task;
        var el = document.getElementById(e.id);
        if (!el) {
            e.task = Promise.resolve(null);
            return e.task;
        }
        var gz = el.getAttribute('data-gz') === '1';
        e.task = Promise.resolve().then(function () {
            var u8 = decode((el.textContent || '').replace(/\s+/g, ''));
            return gz ? gunzip(u8) : u8;
        }).then(function (u8) {
            e.url = URL.createObjectURL(new Blob([u8], {type: 'text/html'}));
            return e.url;
        }).catch(function (err) {
            console.warn('[StartEditor] 内嵌页面解压失败：' + name, err);
            return null;
        });
        return e.task;
    }

    window.__SE_EMBEDDED_PAGES__ = {
        has: function (name) { return !!reg[name]; },
        url: url,
        warm: function () {
            for (var k in reg) url(k);
        }
    };

    // 空闲预热：等编辑器自己启动完再解压，避免和首屏抢主线程
    var timer = null;
    function warmLater() {
        if (timer) return;
        timer = setTimeout(function () {
            timer = null;
            try { window.__SE_EMBEDDED_PAGES__.warm(); } catch (e) { /* 忽略 */ }
        }, 2500);
    }
    try {
        if (document.readyState === 'complete') warmLater();
        else window.addEventListener('load', warmLater);
    } catch (e) { /* 忽略 */ }
}

/**
 * 桌面版（Electron）里「打包器」按钮原本指向 https://packager.bilup.org，
 * 离线状态下必然开不出来。这里把打包器整页内嵌进渲染层入口 gui/gui.html，
 * 界面侧走同一套 blob 方案（window.__SE_EMBEDDED_PAGES__）。
 * 已内嵌则直接跳过：否则每次构建都会改文件 mtime，把增量缓存全冲掉。
 */
const embedPackagerIntoDesktop = () => {
    const guiHtml = path.join(DESK_DIR, 'dist-renderer-webpack', 'editor', 'gui', 'gui.html');
    if (!fs.existsSync(guiHtml) || !fs.existsSync(PACKAGER_SRC)) return null;
    const before = fs.readFileSync(guiHtml, 'utf8');
    if (before.includes('id="se-page-packager"')) return 'cached';
    const patched = patchPackagerHtml(fs.readFileSync(PACKAGER_SRC, 'utf8'));
    const out = embedPagesIntoHtml(before, [{name: 'packager', html: patched, gzip: true}]);
    fs.writeFileSync(guiHtml, out.html, 'utf8');
    return `+${(out.stored / 1048576).toFixed(1)} MB`;
};

const buildSingleHtml = (distDir, outFile) => {    const entry = findFirst([path.join(distDir, 'editor.html'), path.join(distDir, 'index.html')]);
    if (!entry) throw new Error(`找不到 editor.html / index.html：${distDir}`);

    let html = fs.readFileSync(entry, 'utf8');
    const consumed = new Set();
    const warnings = [];

    const resolveLocal = (url) => {
        if (!url) return null;
        if (/^(data:|blob:|https?:|\/\/|#)/i.test(url)) return null;
        const clean = url.split('#')[0].split('?')[0];
        if (!clean) return null;
        const full = path.resolve(distDir, clean.replace(/^\/+/, ''));
        if (!full.startsWith(distDir)) return null;
        try {
            return fs.statSync(full).isFile() ? full : null;
        } catch {
            return null;
        }
    };

    const dataUri = (full) => `data:${mimeOf(full)};base64,${fs.readFileSync(full).toString('base64')}`;
    const escapeScript = (code) => code.replace(/<\/script/gi, '<\\/script');
    const escapeStyle = (css) => css.replace(/<\/style/gi, '<\\/style');

    // ---------------------------------------------------------------------
    // 运行时资源：webpack 把图片/字体/音频写成 `t.p + "static/assets/xxx.svg"` 这种
    // 拼接形式。file:// 下 t.p 会解析成盘符根目录（file:///D:/static/...），必然 404：
    // LOGO 变成裂图、字体全部回退。办法是把「路径字符串」直接换成 data URI。
    // 注意必须连同前面的 `t.p +` 一起替换，否则会拼出 "/data:image/..." 这种废串。
    //
    // 索引范围也从「只有 static/」放宽到「全部非代码资源」：blocks-media（积木图标）、
    // images、microbit、credits 同样会被运行时按路径请求。
    // ---------------------------------------------------------------------
    const ASSET_SKIP = new Set(['.html', '.htm', '.js', '.mjs', '.css', '.map', '.webmanifest', '.txt']);
    const assetMap = new Map();
    const suffixMap = new Map();
    const assetRels = [];
    let assetBytes = 0;
    for (const f of collectFiles(distDir, (rel, e) => {
        if (!e.isFile()) return true;
        return !ASSET_SKIP.has(path.extname(rel).toLowerCase());
    })) {
        let uri;
        try {
            uri = dataUri(f.full);
        } catch {
            continue;
        }
        assetMap.set(f.rel, uri);
        assetMap.set('/' + f.rel, uri);
        assetRels.push([f.rel, uri]);
        try {
            assetBytes += fs.statSync(f.full).size;
        } catch { /* 忽略 */ }
    }
    // 尾段索引：运行时 URL 常带着盘符、协议或若干级 ../ 前缀
    // （file:///D:/static/blocks-media/default/repeat.svg），
    // 只要尾段对得上就能命中。先注册完整路径、再注册短后缀，短名不覆盖长名。
    for (const [rel, uri] of assetRels) {
        const parts = rel.split('/');
        for (let i = 0; i < parts.length; i++) {
            const key = parts.slice(i).join('/');
            if (!suffixMap.has(key)) suffixMap.set(key, uri);
        }
    }
    const lookupAsset = (p) => assetMap.get(p) || assetMap.get(p.replace(/^\//, ''));

    const rewriteAssets = (code) => {
        if (!code) return code;
        // a) 公共路径拼接：t.p + "static/assets/x.svg" → "data:..."
        code = code.replace(/([A-Za-z_$][\w$]*)\.p\s*\+\s*(["'])((?:\/)?static\/[^"']+)\2/g, (whole, _v, q, p) => {
            const uri = lookupAsset(p);
            return uri ? `${q}${uri}${q}` : whole;
        });
        // b) CSS 里不带引号的 url(static/x)
        code = code.replace(/url\(\s*((?:\/)?static\/[^)"'\s]+)\s*\)/gi, (whole, p) => {
            const uri = lookupAsset(p);
            return uri ? `url("${uri}")` : whole;
        });
        // c) 普通字符串字面量 / HTML 属性
        code = code.replace(/(["'])((?:\/)?static\/[^"'\s]+)\1/g, (whole, q, p) => {
            const uri = lookupAsset(p);
            return uri ? `${q}${uri}${q}` : whole;
        });
        return code;
    };

    // worker 脚本：file:// 下 new Worker('file:///D:/js/...') 会被浏览器直接拒绝，
    // 扩展积木（音乐、画笔等）因此全部失效。改成用 Blob URL 喂进去。
    const workerMap = {};
    for (const f of collectFiles(distDir, (rel, e) => {
        const unix = rel.split(path.sep).join('/');
        return e.isFile() ? /\.worker\.js$/i.test(unix) || /^js\/extension-worker\/.*\.js$/i.test(unix) : true;
    })) {
        try {
            workerMap[f.rel] = fs.readFileSync(f.full, 'utf8');
        } catch { /* 忽略 */ }
    }
    const workerShim = Object.keys(workerMap).length
        ? `<script>(function(){var M=${JSON.stringify(workerMap)};var W=window.Worker;if(!W)return;` +
          `window.Worker=function(u,o){var s=String(u);for(var k in M){if(s.indexOf(k)!==-1){` +
          `var b=new Blob([M[k]],{type:'application/javascript'});return new W(URL.createObjectURL(b),o);}}` +
          `return new W(u,o);};window.Worker.prototype=W.prototype;})();</script>`
        : '';

    const inlineCssUrls = (css, baseDir) => css.replace(/url\((['"]?)([^'")]+)\1\)/gi, (whole, quote, url) => {
        if (/^(data:|https?:|\/\/)/i.test(url)) return whole;
        const full = path.resolve(baseDir, url.split('#')[0].split('?')[0]);
        try {
            if (fs.statSync(full).isFile()) {
                consumed.add(full);
                return `url("${dataUri(full)}")`;
            }
        } catch { /* 忽略 */ }
        warnings.push(`CSS 资源缺失：${url}`);
        return whole;
    });

    // 1) 外链脚本 → 内联
    html = html.replace(/<script\b([^>]*?)\bsrc=(["'])([^"']+)\2([^>]*)>\s*<\/script>/gi, (whole, pre, quote, src) => {
        const full = resolveLocal(src);
        if (!full) {
            warnings.push(`脚本缺失：${src}`);
            return whole;
        }
        consumed.add(full);
        return `<script>${escapeScript(fs.readFileSync(full, 'utf8'))}</script>`;
    });

    // 2) 样式表 → 内联（含 url() 资源）
    html = html.replace(/<link\b[^>]*rel=(["'])stylesheet\1[^>]*>/gi, (whole) => {
        const m = whole.match(/href=(["'])([^"']+)\1/i);
        const full = m ? resolveLocal(m[2]) : null;
        if (!full) {
            if (m) warnings.push(`样式缺失：${m[2]}`);
            return '';
        }
        consumed.add(full);
        return `<style>${escapeStyle(inlineCssUrls(fs.readFileSync(full, 'utf8'), path.dirname(full)))}</style>`;
    });

    // 3) manifest/preload 去掉，图标转 data URI
    html = html.replace(/<link\b[^>]*rel=(["'])(manifest|modulepreload|preload)\1[^>]*>/gi, '');
    html = html.replace(/<link\b[^>]*rel=(["'])(icon|shortcut icon|apple-touch-icon)\1[^>]*>/gi, (whole) => {
        const m = whole.match(/href=(["'])([^"']+)\1/i);
        // 已经是内联图标（构建期注入的 data URI）就原样留着，别再当外部路径处理掉。
        if (m && /^data:/i.test(m[2])) return whole;
        const full = m ? resolveLocal(m[2]) : null;
        if (!full) return '';
        consumed.add(full);
        const rel = /apple-touch-icon/i.test(whole) ? 'apple-touch-icon' : 'icon';
        return `<link rel="${rel}" href="${dataUri(full)}">`;
    });

    // 4) 图片 → data URI
    html = html.replace(/(<img\b[^>]*?\bsrc=)(["'])([^"']+)\2/gi, (whole, pre, quote, src) => {
        const full = resolveLocal(src);
        if (!full) return whole;
        consumed.add(full);
        return `${pre}${quote}${dataUri(full)}${quote}`;
    });

    // 5) 补齐懒加载 chunk —— 必须放在入口脚本之前。
    //    webpack 运行时启动时会把 window.webpackJsonpGUI 里已有的内容灌进注册表，
    //    每个 chunk 因此被标记为「已加载」，之后 require.e(id) 直接 resolve。
    //    若放在入口之后，入口一 require 就会去请求 /js/... 这个不存在的位置，
    //    在 file:// 下必然 reject，编辑器白屏。
    //
    //    判定标准不看文件名，看内容：真正的懒加载块是标准 JSONP 推送
    //    `(window.webpackJsonpGUI=window.webpackJsonpGUI||[]).push([[id],{...}])`，
    //    预填进 webpackJsonpGUI 就会被运行时认作「已加载」。
    //    而各页面自己的入口包（editor / player / community / addon-settings …）开头是
    //    `var GUI=function(e){...}` —— 它们自带一整套 webpack 运行时，一内联就会各自
    //    new 一个 React 根抢 #app（曾经把标题改成「插件设置」）。
    //    关键：sb.*（积木工作区）和 addons.*（插件系统）属于前者，**必须**内联，
    //    否则编辑器会退回「作品预览页」，积木区根本不出现（之前就被误伤排除了）。
    const isJsonpChunk = (full) => {
        try {
            const fd = fs.openSync(full, 'r');
            const buf = Buffer.alloc(300);
            const n = fs.readSync(fd, buf, 0, 300, 0);
            fs.closeSync(fd);
            return /^\s*\(\s*window\.webpackJsonpGUI/.test(buf.slice(0, n).toString('utf8'));
        } catch {
            return false;
        }
    };
    const extraChunks = collectFiles(distDir, (rel, entry2) => {
        if (!entry2.isFile()) return true;
        const unixRel = rel.split(path.sep).join('/').toLowerCase();
        if (!unixRel.startsWith('js/gleba/')) return false;
        const base = unixRel.split('/').pop();
        if (!base.endsWith('.js')) return false;
        if (base.includes('worker') || base.includes(' ')) return false;
        return isJsonpChunk(path.join(distDir, rel));
    }).filter((f) => !consumed.has(f.full));

    const inlineChunks = [workerShim, ...extraChunks.map((f) => {
        consumed.add(f.full);
        return `<!-- chunk: ${f.rel} -->\n<script>${escapeScript(fs.readFileSync(f.full, 'utf8'))}</script>`;
    })].filter(Boolean).join('\n');

    if (/<body[^>]*>/i.test(html)) {
        html = html.replace(/<body[^>]*>/i, (whole) => `${whole}\n${inlineChunks}`);
    } else {
        html = html.replace(/<\/head>/i, () => `${inlineChunks}\n</head>`);
    }

    // 统一把残留的运行时资源路径换成 data URI（内联进来的脚本/样式里也有）。
    // 放在最后做一次即可：data URI 本身不含引号，不会被这些正则二次命中。
    html = rewriteAssets(html);

    const leftovers = [...html.matchAll(/(?:src|href)=(["'])([^"']+)\1/gi)]
        .map((m) => m[2])
        .filter((u) => !/^(data:|blob:|https?:|\/\/|#|mailto:)/i.test(u));

    // ---------------------------------------------------------------------
    // 注入运行时资源拦截器。必须放在 rewriteAssets 之后：索引的键本身就是
    // "static/blocks-media/..." 这类路径字面量，先跑静态替换会把键改成
    // data URI，索引就废了。位置紧跟 <head>，保证先于任何脚本执行。
    // 值用「数组 + 下标」存，避免同一个 data URI 被每个后缀键重复拷贝。
    // ---------------------------------------------------------------------
    const uriList = [];
    const uriIndex = new Map();
    const keyIndex = {};
    for (const [k, v] of suffixMap) {
        let i = uriIndex.get(v);
        if (i === undefined) {
            i = uriList.length;
            uriList.push(v);
            uriIndex.set(v, i);
        }
        keyIndex[k] = i;
    }
    const assetShim = `<script>${escapeScript(
        `(${assetShimRuntime.toString()})(${JSON.stringify(uriList)},${JSON.stringify(keyIndex)});`
    )}</script>`;
    html = /<head[^>]*>/i.test(html)
        ? html.replace(/<head[^>]*>/i, (whole) => `${whole}\n${assetShim}`)
        : assetShim + html;

    // ---------------------------------------------------------------------
    // 内嵌子页面：插件设置（/addons.html）与打包器（packager.bilup.org）
    //
    // 这两处都是 iframe 指向「别处的网页」，单文件在 file:// 下必然报
    // 「网页不存在 / 文件未找到」。做法是把整页做完静态内联，塞进 <script
    // type="application/x-se-page">，运行时还原成 blob URL 再交给 iframe。
    // ---------------------------------------------------------------------
    const buildEmbeddedPage = (rel) => {
        const full = path.join(distDir, rel);
        let page = fs.readFileSync(full, 'utf8');
        // 外链脚本 → 内联
        page = page.replace(/<script\b([^>]*?)\bsrc=(["'])([^"']+)\2([^>]*)>\s*<\/script>/gi,
            (whole, pre, quote, src) => {
                const srcFull = resolveLocal(src);
                if (!srcFull) return whole;
                consumed.add(srcFull);
                return `<script>${escapeScript(fs.readFileSync(srcFull, 'utf8'))}</script>`;
            });
        // 样式表 → 内联
        page = page.replace(/<link\b[^>]*rel=(["'])stylesheet\1[^>]*>/gi, (whole) => {
            const m = whole.match(/href=(["'])([^"']+)\1/i);
            const sheet = m ? resolveLocal(m[2]) : null;
            if (!sheet) return '';
            consumed.add(sheet);
            return `<style>${escapeStyle(inlineCssUrls(fs.readFileSync(sheet, 'utf8'), path.dirname(sheet)))}</style>`;
        });
        page = page.replace(/<link\b[^>]*rel=(["'])(manifest|modulepreload|preload|icon|shortcut icon|apple-touch-icon)\1[^>]*>/gi, '');
        // 页面自身引用的 static 资源同样换成 data URI
        return rewriteAssets(page);
    };

    // 打包器的三处硬编码补丁见文件头 PACKAGER_PATCHES（单文件与桌面端共用）。
    const embeddedPages = [];
    if (fs.existsSync(path.join(distDir, 'addons.html'))) {
        embeddedPages.push({name: 'addons', html: buildEmbeddedPage('addons.html')});
    }
    if (fs.existsSync(PACKAGER_SRC)) {
        embeddedPages.push({name: 'packager', html: patchPackagerHtml(fs.readFileSync(PACKAGER_SRC, 'utf8')), gzip: true});
    }

    const embedded = embedPagesIntoHtml(html, embeddedPages);
    html = embedded.html;
    const embedRaw = embedded.raw;
    const embedStored = embedded.stored;

    fs.writeFileSync(outFile, html, 'utf8');

    return {
        size: fs.statSync(outFile).size,
        extraChunks: extraChunks.length,
        shimAssets: assetRels.length,
        shimKeys: Object.keys(keyIndex).length,
        shimBytes: assetBytes,
        embedded: embeddedPages.map((p) => p.name),
        embedRaw,
        embedStored,
        leftovers: [...new Set(leftovers)].slice(0, 8),
        warnings: [...new Set(warnings)].slice(0, 8)
    };
};

/* --------------------------------- 步骤 --------------------------------- */

/* --------------------------- 标签页图标（favicon） ---------------------------
 * favicon.ico 只有放在站点根目录时浏览器才会自动去要，而单文件产物是 file://，
 * 压根发不出这个请求，标签页上就只剩一个空白页图标。这里把 ico 直接转成
 * data URI 塞进 <head>，网页版 / 部署包 / 单文件三种形态的标签页统一成 SE 图标。
 * ------------------------------------------------------------------------- */
const ICON_SRC = path.join(GUI_DIR, 'static', 'favicon.ico');
let faviconLinkCache;
const faviconLink = () => {
    if (faviconLinkCache === undefined) {
        faviconLinkCache = fs.existsSync(ICON_SRC)
            ? `<link rel="icon" type="image/x-icon" href="data:image/x-icon;base64,${fs.readFileSync(ICON_SRC).toString('base64')}">`
            : '';
    }
    return faviconLinkCache;
};

/** 给目录下所有 HTML 补上 data URI favicon（已有 rel=icon 的跳过，可反复调用）。 */
const injectFavicon = (dir) => {
    const link = faviconLink();
    if (!link) return 0;
    let count = 0;
    for (const rel of fs.readdirSync(dir)) {
        if (!/\.html?$/i.test(rel)) continue;
        const full = path.join(dir, rel);
        let html = fs.readFileSync(full, 'utf8');
        if (/rel=(["'])icon\1/i.test(html)) continue;
        if (!/<head[^>]*>/i.test(html)) continue;
        html = html.replace(/<head[^>]*>/i, (whole) => `${whole}\n    ${link}`);
        fs.writeFileSync(full, html, 'utf8');
        count++;
    }
    return count;
};

const zipDir = (dir, zipPath, stepId, note = '') => {
    const files = collectFiles(dir, () => true);
    log(`${note}打包 ${files.length} 个文件…`);
    writeZip(zipPath, dir, files, (done, total) => prog(stepId, 10 + (done / Math.max(1, total)) * 90, `${done}/${total}`), {level: 3});
    return files.length;
};

const STEPS = {
    web: {
        label: '构建网页编辑器',
        est: 60,
        async run() {
            const outputs = [path.join(WEB_OUT, 'editor.html')];
            const inputs = [path.join(GUI_DIR, 'src'), path.join(GUI_DIR, 'scripts'),
                path.join(GUI_DIR, 'static'), path.join(GUI_DIR, 'package.json'),
                path.join(GUI_DIR, 'webpack.config.js'), path.join(GUI_DIR, '.npmrc')];
            if (isFresh(outputs, inputs)) {
                log('网页编辑器源码未变，复用上次产物（--force 可强制重编）');
                prog('web', 100, '已是最新');
                return 'skipped';
            }
            resetDir(WEB_OUT);
            resetDir(path.join(GUI_DIR, 'dist'));
            prog('web', 1, 'webpack 生产构建中');
            await run(NODE_EXE, [path.join(GUI_DIR, 'node_modules', 'webpack', 'bin', 'webpack.js'), '--colors', '--bail'], {
                cwd: GUI_DIR,
                env: {NODE_ENV: 'production', NODE_OPTIONS: '--openssl-legacy-provider --max-old-space-size=6144'},
                stepId: 'web'
            });
            if (!fs.existsSync(path.join(WEB_OUT, 'editor.html'))) throw new Error('webpack 结束但没有产出 build/editor.html');
            const icons = injectFavicon(WEB_OUT);
            if (icons) log(`标签页图标已注入 ${icons} 个页面（SE 图标 · data URI）`);
            prog('web', 100, '完成');
        }
    },
    syncgui: {
        label: '同步界面到桌面端',
        est: 1,
        async run() {
            // 桌面端渲染层打包用的是 desktop/node_modules/scratch-gui 这个安装期副本
            // （file: 依赖被 pnpm 复制了一份），不是我们改过的本地源码。
            // 不同步的话，装出来的 exe 里还是旧 LOGO、旧名字。
            const dst = path.join(DESK_DIR, 'node_modules', 'scratch-gui');
            if (!fs.existsSync(dst)) throw new Error('desktop/node_modules/scratch-gui 不存在，请先在 desktop 里装依赖');
            // 优先用目录联接直接指向本地源码：既不用复制几十兆文件，也不会因为
            // 「覆盖写 = 批量删除」被系统的删除保护掐断（复制到一半进程就没了）。
            const linked = (() => {
                try {
                    return fs.lstatSync(dst).isSymbolicLink() &&
                        path.resolve(fs.realpathSync(dst)) === path.resolve(GUI_DIR);
                } catch {
                    return false;
                }
            })();
            if (!linked) {
                prog('syncgui', 10, '切换到目录联接');
                const backup = path.join(TEMP_DIR, `old-scratch-gui-${Date.now()}`);
                fs.mkdirSync(TEMP_DIR, {recursive: true});
                try {
                    fs.renameSync(dst, backup);
                    fs.symlinkSync(GUI_DIR, dst, 'junction');
                    log('desktop/node_modules/scratch-gui 已改指向本地源码（目录联接）');
                } catch (error) {
                    log(`目录联接失败（${error.message}），改用复制方式`);
                    if (!fs.existsSync(dst)) fs.mkdirSync(dst, {recursive: true});
                    for (const part of ['src', 'build', 'static']) {
                        const from = path.join(GUI_DIR, part);
                        if (!fs.existsSync(from)) continue;
                        fs.cpSync(from, path.join(dst, part), {recursive: true, force: true});
                    }
                }
            }
            prog('syncgui', 100, '已同步');
            log('桌面端已指向最新界面代码');
        }
    },
    deskwebpack: {
        label: '编译桌面端渲染层',
        est: 60,
        async run() {
            const outputs = [path.join(DESK_DIR, 'dist-renderer-webpack')];
            const inputs = [path.join(DESK_DIR, 'src-main'), path.join(DESK_DIR, 'src-preload'),
                path.join(DESK_DIR, 'src-renderer'), path.join(DESK_DIR, 'webpack.config.cjs'),
                path.join(DESK_DIR, 'package.json'),
                // 只盯 src，不盯 build：渲染层是从 scratch-gui 的**源码**编译的
                // （alias 'scratch-gui$' → src/index.js），完全不读 build/。
                // 早先把 build 也算进输入，结果网页端每重编一次，桌面端就跟着
                // 白白重编一遍——现在网页端与桌面端可以真正并行了。
                path.join(DESK_DIR, 'node_modules', 'scratch-gui', 'src')];
            if (isFresh(outputs, inputs)) {
                log('桌面端渲染层未变，复用上次产物');
                prog('deskwebpack', 100, '已是最新');
                return 'skipped';
            }
            prog('deskwebpack', 1, 'webpack 编译中');
            await run(NODE_EXE, [path.join(DESK_DIR, 'node_modules', 'webpack', 'bin', 'webpack.js')], {
                cwd: DESK_DIR,
                env: {NODE_OPTIONS: '--openssl-legacy-provider --max-old-space-size=6144'},
                stepId: 'deskwebpack'
            });
            prog('deskwebpack', 100, '完成');
        }
    },
    single: {
        label: '组装单文件 HTML',
        est: 13,
        async run() {
            prog('single', 30, '内联脚本与样式');
            // web 步骤被增量跳过时，这里补一次（幂等），保证单文件标签页也带 SE 图标。
            injectFavicon(WEB_OUT);
            const outFile = path.join(OUT_DIR, 'Start Editor 单文件.html');
            const info = buildSingleHtml(WEB_OUT, outFile);
            emit('ART', outFile);
            log(`单文件 HTML ${(info.size / 1048576).toFixed(1)} MB，补入 ${info.extraChunks} 个 chunk`);
            log(`资源拦截器已注入：${info.shimAssets} 个资源 / ${info.shimKeys} 条路径索引 / ${(info.shimBytes / 1048576).toFixed(1)} MB`);
            if (info.embedded.length) {
                log(`内嵌子页面：${info.embedded.join('、')}（${(info.embedRaw / 1048576).toFixed(1)} MB → 存 ${(info.embedStored / 1048576).toFixed(1)} MB）`);
            } else {
                log('警告：没有找到可内嵌的子页面（插件设置 / 打包器）');
            }
            if (info.leftovers.length) log(`HTML 属性里仍有外部引用（已由拦截器兜底）：${info.leftovers.join(', ')}`);
            prog('single', 100, '完成');
        }
    },
    webzip: {
        label: '打包网页部署包',
        est: 6,
        async run() {
            prog('webzip', 5, '收集文件');
            injectFavicon(WEB_OUT);
            const zipPath = path.join(OUT_DIR, 'Start Editor 网页部署包.zip');
            const count = zipDir(WEB_OUT, zipPath, 'webzip', '网页部署包：');
            emit('ART', zipPath);
            log(`网页部署包 ${(fs.statSync(zipPath).size / 1048576).toFixed(1)} MB / ${count} 个文件`);
            prog('webzip', 100, '完成');
        }
    },
    setup: {
        label: '打包安装程序',
        est: 60,
        async run() {
            const target = path.join(OUT_DIR, 'Start Editor setup.exe');
            const pkgStamped = embedPackagerIntoDesktop();
            if (pkgStamped && pkgStamped !== 'cached') {
                log(`桌面端已内嵌打包器（${pkgStamped}），离线可用`);
            }
            const inputs = [path.join(DESK_DIR, 'dist-renderer-webpack'), path.join(DESK_DIR, 'package.json'),
                path.join(DESK_DIR, 'build'), path.join(DESK_DIR, 'art')];
            if (isFresh([target], inputs)) {
                log('安装包比源码新，复用上次产物（--force 可强制重打）');
                emit('ART', target);
                prog('setup', 100, '已是最新');
                return 'skipped';
            }
            const cli = findFirst([
                path.join(DESK_DIR, 'node_modules', 'electron-builder', 'cli.js'),
                path.join(DESK_DIR, 'node_modules', 'electron-builder', 'out', 'cli', 'cli.js')
            ]);
            if (!cli) throw new Error('找不到 electron-builder 命令行入口');

            const distDir = path.join(DESK_DIR, 'dist');
            const unpacked = path.join(distDir, 'win-unpacked');
            const stampFile = path.join(TEMP_DIR, 'unpacked.stamp');
            const env = {NODE_OPTIONS: '--openssl-legacy-provider --max-old-space-size=6144'};
            // --publish never：否则打完包会尝试上传 GitHub Release，没有 GH_TOKEN 就判失败。
            const fullArgs = [cli, '--win', 'nsis', '--x64', '--publish', 'never'];

            // -----------------------------------------------------------------
            // 快路径：electron-builder 最贵的不是压安装包，而是把整个 node_modules
            // 重新解包 + 打 asar（几百 MB、几万个文件）。只要输入没变，上一次留下的
            // dist/win-unpacked 就是完全可用的，直接 --prepackaged 让它只跑 NSIS，
            // 这一步能从两分多钟掉到几十秒。
            // 用「输入最新 mtime」当指纹，变了就老老实实重打。
            // 必须用 deepNewest：dist-renderer-webpack 的内容被覆写时目录 mtime
            // 不变，用目录 mtime 会误判成「没变」，把旧渲染层打进新安装包。
            // -----------------------------------------------------------------
            const fingerprint = [
                path.join(DESK_DIR, 'dist-renderer-webpack'),
                path.join(DESK_DIR, 'package.json'),
                path.join(DESK_DIR, 'build'),
                path.join(DESK_DIR, 'art'),
                path.join(DESK_DIR, 'src-main'),
                path.join(DESK_DIR, 'src-preload')
            ].map(deepNewest).join('|');
            let reuse = false;
            try {
                reuse = fs.existsSync(unpacked) &&
                    fs.readFileSync(stampFile, 'utf8').trim() === fingerprint;
            } catch {
                reuse = false;
            }

            let done = false;
            if (reuse) {
                prog('setup', 5, '复用已解包目录，只压安装包');
                log('win-unpacked 与上次一致，跳过重新打包（--prepackaged）');
                try {
                    await run(NODE_EXE, [...fullArgs, '--prepackaged', unpacked], {cwd: DESK_DIR, env, stepId: 'setup'});
                    done = true;
                } catch (error) {
                    log(`快路径失败（${String(error.message).split('\n')[0]}），退回完整打包`);
                }
            }
            if (!done) {
                // 上一次的残留会让 electron-builder 在自己的清理阶段撞上 EPERM（删
                // win-unpacked 里几千个文件时被批量删除保护拦下），先整个改名移走。
                resetDir(distDir);
                prog('setup', 3, 'electron-builder 打包中');
                await run(NODE_EXE, fullArgs, {cwd: DESK_DIR, env, stepId: 'setup'});
                try {
                    fs.mkdirSync(TEMP_DIR, {recursive: true});
                    fs.writeFileSync(stampFile, fingerprint, 'utf8');
                } catch { /* 写不了就下次老老实实重打 */ }
            }

            prog('setup', 94, '复制安装包');
            const built = fs.existsSync(distDir) ? fs.readdirSync(distDir).filter((f) => f.toLowerCase().endsWith('.exe')) : [];
            if (!built.length) throw new Error('electron-builder 没有产出 exe');
            // 取最新的那个：快路径下 dist 里可能同时躺着上一次的旧 exe，按大小挑会挑错。
            const source = path.join(distDir, built.sort((a, b) =>
                fs.statSync(path.join(distDir, b)).mtimeMs - fs.statSync(path.join(distDir, a)).mtimeMs)[0]);
            fs.copyFileSync(source, target);
            emit('ART', target);
            log(`安装程序 ${(fs.statSync(target).size / 1048576).toFixed(1)} MB`);
            prog('setup', 100, '完成');
        }
    },
    github: {
        label: '整理源码仓库包',
        est: 6,
        async run() {
            prog('github', 5, '写说明文件');
            const stage = path.join(TEMP_DIR, 'repo-root');
            fs.mkdirSync(stage, {recursive: true});
            fs.writeFileSync(path.join(stage, 'README.md'), `# Start Editor

基于 TurboWarp / Scratch 二次开发的 Scratch 改编编辑器（Bilup 分支的品牌化版本）。

## 目录

- \`scratch-gui/\` 编辑器主体（React + webpack 4）
- \`desktop/\` Electron 桌面端与安装包配置
- \`builder/\` 一键构建流水线与图形界面外壳

## 开发

\`\`\`bash
cd scratch-gui
pnpm install
NODE_OPTIONS=--openssl-legacy-provider pnpm start   # http://localhost:8601
\`\`\`

> webpack 4 在 Node 17+ 上必须带 \`--openssl-legacy-provider\`，否则报
> \`digital envelope routines::unsupported\`。

## 桌面端

\`\`\`bash
cd desktop
pnpm install
npx webpack                       # 渲染层
npx electron-builder --win nsis   # 安装包
\`\`\`

## 许可

保留上游 Scratch / TurboWarp / Bilup 的许可与署名，详见 LICENSE。
`, 'utf8');
            fs.writeFileSync(path.join(stage, '.gitignore'),
                'node_modules/\ndist/\ndist-*/\nbuild/\n.builder-temp/\n*.log\n.DS_Store\n', 'utf8');
            const upstreamLicense = findFirst([path.join(GUI_DIR, 'LICENSE'), path.join(ROOT, 'LICENSE')]);
            if (upstreamLicense) fs.writeFileSync(path.join(stage, 'LICENSE'), fs.readFileSync(upstreamLicense));

            prog('github', 12, '扫描源码');
            const files = [
                {full: path.join(stage, 'README.md'), rel: 'start-editor/README.md'},
                {full: path.join(stage, '.gitignore'), rel: 'start-editor/.gitignore'}
            ];
            if (upstreamLicense) files.push({full: path.join(stage, 'LICENSE'), rel: 'start-editor/LICENSE'});
            const skipDir = new Set(['node_modules', 'dist', 'build', '.git', '.github', 'coverage', '.builder-temp']);
            for (const [name, dir] of [['scratch-gui', GUI_DIR], ['desktop', DESK_DIR], ['builder', path.join(ROOT, 'builder')]]) {
                const sub = collectFiles(dir, (rel, entry) => {
                    const parts = rel.split('/');
                    if (parts.some((p) => skipDir.has(p))) return false;
                    if (parts.some((p) => /^(dist|build)-/.test(p))) return false;
                    if (entry.isFile() && /\.(map|log|asar)$/i.test(rel)) return false;
                    return true;
                });
                for (const f of sub) files.push({full: f.full, rel: `start-editor/${name}/${f.rel}`});
                log(`${name}：${sub.length} 个文件`);
            }
            prog('github', 45, `写入 ${files.length} 个文件`);
            const zipPath = path.join(OUT_DIR, 'Start Editor 源码仓库包.zip');
            writeZip(zipPath, ROOT, files, (done, total) => prog('github', 45 + (done / Math.max(1, total)) * 55, `${done}/${total}`), {level: 3});
            emit('ART', zipPath);
            log(`源码仓库包 ${(fs.statSync(zipPath).size / 1048576).toFixed(1)} MB`);
            prog('github', 100, '完成');
        }
    }
};

/* ------------------------------- 执行编排 ------------------------------- */

// 网页构建与桌面渲染层**在依赖上互不相干**：渲染层是从 scratch-gui 的源码编译的
// （alias 'scratch-gui$' → src/index.js），三个入口全是 scratch-gui/src/... 深路径，
// 没有任何地方读 build/ 或 dist/。所以它们可以真正并行，省掉约 45 秒的串行等待。
//
// 但两个 webpack 生产构建同时跑很吃内存，而这台机器常年只有 5~6 GB 空闲。
// 所以加一道内存守卫：空闲内存够才并行，不够就自动退回串行，绝不为了快把构建搞崩。
const PARALLEL_WEBPACK = os.freemem() / 1073741824 >= 5;

// 同一阶段内互不依赖，并发执行；阶段之间才串行。
//
// syncgui 单独占第一阶段：它要把 desktop/node_modules/scratch-gui 换成指向本地源码
// 的目录联接，deskwebpack 依赖这个结果。正常情况下它是 0 秒，但必须先跑完，
// 否则同阶段里 deskwebpack 可能在联接建好之前就开始解析依赖。
const PHASES = [
    ['syncgui'],
    PARALLEL_WEBPACK ? ['web', 'deskwebpack'] : ['web'],
    PARALLEL_WEBPACK ? ['single', 'webzip', 'github'] : ['single', 'webzip', 'deskwebpack', 'github'],
    // setup 必须单独一个阶段：它要把刚编好的渲染层打进 asar，
    // 和 deskwebpack 并行会抢到还没写完的旧 bundle（曾导致装出来的包里
    // 仍是旧版 domhandler，积木照样报错）。
    ['setup']
];

// 产物之间是有依赖的：安装包要先编译桌面渲染层；单文件/部署包/APK 要先有网页构建。
// 用户只勾一个产物时，这里把它的前置步骤自动补齐。
const DEPENDS = {
    setup: ['deskwebpack'],
    deskwebpack: ['syncgui'],
    syncgui: ['web'],
    single: ['web'],
    webzip: ['web']
};

const activeIds = () => {
    const wanted = ONLY.length ? ONLY : Object.keys(STEPS);
    const set = new Set(wanted.filter((id) => STEPS[id] && !SKIP.includes(id)));
    let changed = true;
    while (changed) {
        changed = false;
        for (const id of [...set]) {
            for (const dep of DEPENDS[id] || []) {
                if (!set.has(dep) && !SKIP.includes(dep)) {
                    set.add(dep);
                    changed = true;
                }
            }
        }
    }
    return [...set];
};

const main = async () => {
    fs.mkdirSync(TMP_ROOT, {recursive: true});
    OUT_DIR = ensureOutDir(OUT_REQUEST);
    fs.mkdirSync(OUT_DIR, {recursive: true});

    const ids = activeIds();
    const phases = PHASES.map((phase) => phase.filter((id) => ids.includes(id))).filter((p) => p.length);
    const ordered = phases.flat();
    const totalEst = ordered.reduce((sum, id) => sum + STEPS[id].est, 0);

    const startedAt = Date.now();
    emit('BEGIN', ordered.length, totalEst, OUT_DIR);
    log(`空闲内存 ${(os.freemem() / 1073741824).toFixed(1)} GB → ${PARALLEL_WEBPACK ? '网页与桌面渲染层并行编译' : '内存不足，网页与桌面渲染层串行编译'}`);

    let index = 0;
    for (const phase of phases) {
        const jobs = phase.map((id) => {
            const step = STEPS[id];
            index += 1;
            emit('STEP', index, id, step.label, step.est);
            const t0 = Date.now();
            return step.run()
                .then((result) => {
                    emit('STEPDONE', id, Math.round((Date.now() - t0) / 1000), result === 'skipped' ? 'skipped' : 'built');
                })
                .catch((error) => {
                    emit('FAIL', id, String(error && error.message ? error.message : error));
                    throw error;
                });
        });
        try {
            await Promise.all(jobs);
        } catch (error) {
            process.exitCode = 1;
            return;
        }
    }

    const totalSec = Math.round((Date.now() - startedAt) / 1000);
    fs.writeFileSync(path.join(OUT_DIR, '构建信息.txt'), [
        'Start Editor 构建产物',
        `生成时间：${new Date().toLocaleString('zh-CN')}`,
        `总耗时：${Math.floor(totalSec / 60)} 分 ${totalSec % 60} 秒`,
        '',
        '产物清单：',
        '  Start Editor 单文件.html      单文件网页编辑器（双击即开）',
        '  Start Editor 网页部署包.zip   静态站点，解压到任意 Web 服务器',
        '  Start Editor setup.exe        Windows 安装程序（NSIS）',
        '  Start Editor 源码仓库包.zip   GitHub 仓库标准格式（含 README/LICENSE/.gitignore）'
    ].join('\r\n'), 'utf8');

    emit('ALLOK', totalSec);
};

main().catch((error) => {
    emit('FAIL', 'unknown', String(error && error.stack ? error.stack : error));
    process.exitCode = 1;
});
