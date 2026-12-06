const {app, BrowserWindow, ipcMain, shell, dialog} = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const {spawn} = require('child_process');

// ---- 诊断日志（写文件，控制台在打包后看不到）--------------------------
const LOG_FILE = path.join(os.tmpdir(), 'start-editor-builder.log');
try {
    if (fs.existsSync(LOG_FILE) && fs.statSync(LOG_FILE).size > 512 * 1024) fs.unlinkSync(LOG_FILE);
} catch (error) { /* 忽略 */ }
const DEBUG = process.env.SE_BUILDER_DEBUG === '1';
const trace = (msg) => {
    if (!DEBUG) return;
    try {
        fs.appendFileSync(LOG_FILE, `${new Date().toISOString()} ${msg}\n`);
    } catch (error) { /* 忽略 */ }
};

trace('main.js loaded');

// 这台机器是云桌面，虚拟显卡和 Chromium 150 不对付，GPU 进程会以退出码 5 自杀。
// 一个只画进度条的窗口没必要碰硬件加速，直接全程 CPU。
app.disableHardwareAcceleration();
app.commandLine.appendSwitch('disable-gpu');
app.commandLine.appendSwitch('no-sandbox');
app.commandLine.appendSwitch('disable-dev-shm-usage');
app.commandLine.appendSwitch('disable-gpu-compositing');

app.on('render-process-gone', (event, contents, details) => {
    trace(`render-process-gone ${JSON.stringify(details)}`);
});
app.on('child-process-gone', (event, details) => {
    trace(`child-process-gone ${details.type} ${details.reason} ${details.exitCode}`);
});
app.on('window-all-closed', () => trace('window-all-closed'));

let child = null;

// 判断某个目录是不是项目根（有便携 node 和构建脚本）
const looksLikeRoot = (dir) => {
    try {
        return fs.existsSync(path.join(dir, 'tools', 'node', 'node.exe')) &&
            fs.existsSync(path.join(dir, 'builder', 'build.mjs'));
    } catch (error) {
        return false;
    }
};

// 查找根目录：先看自己，再向上逐层看，每层顺便看看子目录。
// 「只向上」是不够的 —— 构建器通常躺在 新版StartEditor/Start Editor 构建器/，
// 而真正的源码根 新版StartEditor/Bilup-src 是它的兄弟，不在祖先链上。
const findRoot = (start) => {
    if (process.env.SE_ROOT && looksLikeRoot(process.env.SE_ROOT)) return process.env.SE_ROOT;
    let dir = start;
    for (let i = 0; i < 8; i++) {
        if (looksLikeRoot(dir)) return dir;
        try {
            const entries = fs.readdirSync(dir, {withFileTypes: true});
            if (entries.length <= 80) {
                for (const entry of entries) {
                    if (!entry.isDirectory()) continue;
                    const child = path.join(dir, entry.name);
                    if (looksLikeRoot(child)) return child;
                }
            }
        } catch (error) { /* 权限或路径异常，忽略这一层 */ }
        const parent = path.dirname(dir);
        if (parent === dir) break;
        dir = parent;
    }
    return null;
};

const appStartDir = () => process.env.PORTABLE_EXECUTABLE_DIR || path.dirname(process.execPath);
const ROOT = findRoot(appStartDir()) || findRoot(__dirname);
const DEFAULT_OUT = path.join(os.homedir(), 'Desktop', 'Start Editor 构建产物');

// 记住上次选的输出目录与勾选的产物，省得每次重选。
const CONFIG_FILE = () => path.join(app.getPath('userData'), 'builder-config.json');
const readConfig = () => {
    try {
        return JSON.parse(fs.readFileSync(CONFIG_FILE(), 'utf8'));
    } catch {
        return {};
    }
};
const writeConfig = (patch) => {
    const next = {...readConfig(), ...patch};
    try {
        fs.mkdirSync(path.dirname(CONFIG_FILE()), {recursive: true});
        fs.writeFileSync(CONFIG_FILE(), JSON.stringify(next, null, 2), 'utf8');
    } catch (error) { /* 忽略 */ }
    return next;
};

let win = null;

const createWindow = () => {
    trace(`createWindow root=${ROOT}`);
    win = new BrowserWindow({
        width: 860,
        height: 700,
        minWidth: 720,
        minHeight: 560,
        backgroundColor: '#F7F7F8',
        autoHideMenuBar: true,
        title: 'Start Editor 构建器',
        icon: path.join(__dirname, 'icon.ico'),
        webPreferences: {
            preload: path.join(__dirname, 'preload.js'),
            contextIsolation: true,
            nodeIntegration: false
        }
    });
    win.once('ready-to-show', () => trace('ready-to-show'));
    win.webContents.on('did-finish-load', () => trace('did-finish-load'));
    win.webContents.on('render-process-gone', (event, details) => trace(`wc render gone ${JSON.stringify(details)}`));
    win.loadFile(path.join(__dirname, 'index.html')).then(() => trace('loadFile done')).catch((error) => trace(`loadFile error ${error.message}`));
    if (!ROOT) {
        win.webContents.once('did-finish-load', () => {
            win.webContents.send('fatal', `找不到项目根目录（需要含 tools\\node\\node.exe 与 builder\\build.mjs）。\n请把本程序放在 D:\\神秘文件\\新版StartEditor\\ 下再运行。\n当前查找起点：${appStartDir()}`);
        });
    }
};

const send = (channel, payload) => {
    if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
};

ipcMain.handle('env', () => {
    const config = readConfig();
    return {
        root: ROOT,
        nodeExe: ROOT ? path.join(ROOT, 'tools', 'node', 'node.exe') : null,
        script: ROOT ? path.join(ROOT, 'builder', 'build.mjs') : null,
        outDir: config.outDir || DEFAULT_OUT,
        defaultOut: DEFAULT_OUT,
        selected: config.selected || null
    };
});

ipcMain.handle('choose-out', async () => {
    const current = readConfig().outDir || DEFAULT_OUT;
    const result = await dialog.showOpenDialog(win, {
        title: '选择构建产物存放位置',
        defaultPath: fs.existsSync(current) ? current : os.homedir(),
        properties: ['openDirectory', 'createDirectory']
    });
    if (result.canceled || !result.filePaths.length) return null;
    const picked = path.join(result.filePaths[0], 'Start Editor 构建产物');
    writeConfig({outDir: picked});
    return picked;
});

ipcMain.handle('save-selection', (event, selected) => {
    writeConfig({selected});
    return true;
});

ipcMain.handle('save-out', (event, outDir) => {
    writeConfig({outDir});
    return true;
});

ipcMain.handle('start', (event, options = {}) => {
    if (child || !ROOT) return {ok: false, error: '无法启动'};
    const nodeExe = path.join(ROOT, 'tools', 'node', 'node.exe');
    const script = path.join(ROOT, 'builder', 'build.mjs');
    const outDir = options.outDir || readConfig().outDir || DEFAULT_OUT;
    const only = Array.isArray(options.only) ? options.only : [];
    writeConfig({outDir, selected: only});
    if (!only.length) return {ok: false, error: '至少要勾选一个产物'};

    const args = [script, '--out', outDir];
    if (only.length < 5) args.push(`--only=${only.join(',')}`);

    child = spawn(nodeExe, args, {
        cwd: ROOT,
        env: {
            ...process.env,
            PATH: `${path.dirname(nodeExe)};${process.env.PATH || ''}`,
            ELECTRON_RUN_AS_NODE: '',
            TEMP: path.join(ROOT, '.builder-temp', 'tmp'),
            TMP: path.join(ROOT, '.builder-temp', 'tmp')
        },
        windowsHide: true
    });

    let buf = '';
    const onData = (raw) => {
        buf += String(raw);
        const lines = buf.split('\n');
        buf = lines.pop();
        for (const line of lines) send('line', line.replace(/\r$/, ''));
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.on('close', (code) => {
        send('exit', code);
        child = null;
    });
    return {ok: true};
});

ipcMain.handle('stop', () => {
    if (!child) return false;
    try {
        child.kill();
    } catch (error) {
        return false;
    }
    return true;
});

ipcMain.handle('open-out', () => {
    const outDir = readConfig().outDir || DEFAULT_OUT;
    try {
        fs.mkdirSync(outDir, {recursive: true});
    } catch (error) { /* 联接或权限问题，交给 shell 处理 */ }
    shell.openPath(outDir);
    return true;
});

app.whenReady().then(() => {
    trace('app ready');
    createWindow();
});

app.on('window-all-closed', () => {
    if (child) {
        try {
            child.kill();
        } catch (error) { /* 忽略 */ }
    }
    app.quit();
});
