// 极简 ZIP 打包器（deflate + CRC32），只依赖 Node 内置模块。
// 之所以自己写：这台机器上没有 zip 命令，PowerShell 的 Compress-Archive 在
// 大目录上又慢又容易卡在安全删除拦截上。自己走 fs 读文件、zlib 压缩，
// 路径和排除规则完全可控。
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const CRC_TABLE = (() => {
    const table = new Int32Array(256);
    for (let i = 0; i < 256; i++) {
        let c = i;
        for (let k = 0; k < 8; k++) {
            c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
        }
        table[i] = c;
    }
    return table;
})();

const crc32 = (buf) => {
    let c = 0 ^ (-1);
    for (let i = 0; i < buf.length; i++) {
        c = (c >>> 8) ^ CRC_TABLE[(c ^ buf[i]) & 0xFF];
    }
    return (c ^ (-1)) >>> 0;
};

const dosDateTime = (date) => {
    const time = ((date.getHours() & 0x1F) << 11) |
        ((date.getMinutes() & 0x3F) << 5) |
        ((date.getSeconds() / 2) & 0x1F);
    const day = (((date.getFullYear() - 1980) & 0x7F) << 9) |
        (((date.getMonth() + 1) & 0x0F) << 5) |
        (date.getDate() & 0x1F);
    return {time, day};
};

/**
 * 递归收集文件。filter(relativePath, stats) 返回 false 则跳过该目录/文件。
 */
export const collectFiles = (rootDir, filter) => {
    const out = [];
    const walk = (dir) => {
        for (const entry of fs.readdirSync(dir, {withFileTypes: true})) {
            const full = path.join(dir, entry.name);
            const rel = path.relative(rootDir, full).split(path.sep).join('/');
            if (entry.isDirectory()) {
                if (filter && !filter(rel, entry)) continue;
                // 符号链接/联接目录：不跟进，避免无限递归
                walk(full);
            } else if (entry.isFile()) {
                if (filter && !filter(rel, entry)) continue;
                out.push({full, rel});
            }
        }
    };
    walk(rootDir);
    return out;
};

/**
 * 把一组文件写成 zip。
 * @param {string} zipPath 输出路径
 * @param {string} rootDir 基准目录（relative 路径相对于它）
 * @param {Array<{full:string, rel:string}>} files
 * @param {(done:number,total:number)=>void} onProgress
 */
export const writeZip = (zipPath, rootDir, files, onProgress, options = {}) => {
    const level = options.level === undefined ? 6 : options.level;
    const fd = fs.openSync(zipPath, 'w');
    const central = [];
    let offset = 0;
    let done = 0;

    const write = (buf) => {
        fs.writeSync(fd, buf, 0, buf.length, offset);
        offset += buf.length;
    };

    try {
        for (const {full, rel} of files) {
            const stat = fs.statSync(full);
            const raw = fs.readFileSync(full);
            // 图片/字体/音视频本来就已经压缩过，再 deflate 只是白烧 CPU。
            // 大目录打包（几十万个字节）时这一条能省下将近一半时间。
            const alreadyCompressed = /\.(png|jpe?g|gif|webp|ico|woff2?|mp3|mp4|zip|7z|gz)$/i.test(full);
            const deflated = alreadyCompressed ? raw : zlib.deflateRawSync(raw, {level});
            const useDeflate = !alreadyCompressed && deflated.length < raw.length;
            const payload = useDeflate ? deflated : raw;
            const method = useDeflate ? 8 : 0;
            const crc = crc32(raw);
            const {time, day} = dosDateTime(stat.mtime);
            const nameBuf = Buffer.from(rel, 'utf8');

            const local = Buffer.alloc(30);
            local.writeUInt32LE(0x04034b50, 0);
            local.writeUInt16LE(20, 4);
            local.writeUInt16LE(0x0800, 6);       // UTF-8 文件名标志
            local.writeUInt16LE(method, 8);
            local.writeUInt16LE(time, 10);
            local.writeUInt16LE(day, 12);
            local.writeUInt32LE(crc, 14);
            local.writeUInt32LE(payload.length, 18);
            local.writeUInt32LE(raw.length, 22);
            local.writeUInt16LE(nameBuf.length, 26);
            local.writeUInt16LE(0, 28);

            const localOffset = offset;
            write(local);
            write(nameBuf);
            write(payload);

            central.push({nameBuf, method, time, day, crc, compSize: payload.length, rawSize: raw.length, localOffset});
            done++;
            if (onProgress && done % 200 === 0) onProgress(done, files.length);
        }

        const centralStart = offset;
        for (const e of central) {
            const head = Buffer.alloc(46);
            head.writeUInt32LE(0x02014b50, 0);
            head.writeUInt16LE(0x031E, 4);        // made by: unix + 3.0
            head.writeUInt16LE(20, 6);
            head.writeUInt16LE(0x0800, 8);
            head.writeUInt16LE(e.method, 10);
            head.writeUInt16LE(e.time, 12);
            head.writeUInt16LE(e.day, 14);
            head.writeUInt32LE(e.crc, 16);
            head.writeUInt32LE(e.compSize, 20);
            head.writeUInt32LE(e.rawSize, 24);
            head.writeUInt16LE(e.nameBuf.length, 28);
            head.writeUInt16LE(0, 30);
            head.writeUInt16LE(0, 32);
            head.writeUInt16LE(0, 34);
            head.writeUInt16LE(0, 36);
            head.writeUInt32LE(e.method === 8 ? 0x81A40000 : 0, 38); // 外部属性(权限)
            head.writeUInt32LE(e.localOffset, 42);
            write(head);
            write(e.nameBuf);
        }
        const centralSize = offset - centralStart;

        const end = Buffer.alloc(22);
        end.writeUInt32LE(0x06054b50, 0);
        end.writeUInt16LE(0, 4);
        end.writeUInt16LE(0, 6);
        end.writeUInt16LE(central.length, 8);
        end.writeUInt16LE(central.length, 10);
        end.writeUInt32LE(centralSize, 12);
        end.writeUInt32LE(centralStart, 16);
        end.writeUInt16LE(0, 20);
        write(end);
    } finally {
        fs.closeSync(fd);
    }
    if (onProgress) onProgress(files.length, files.length);
    return files.length;
};
