# Start Editor

基于 TurboWarp / Scratch 二次开发的 Scratch 改编编辑器（Bilup 分支的品牌化版本）。

## 目录

- `scratch-gui/` 编辑器主体（React + webpack 4）
- `desktop/` Electron 桌面端与安装包配置
- `builder/` 一键构建流水线与图形界面外壳

## 开发

```bash
cd scratch-gui
pnpm install
NODE_OPTIONS=--openssl-legacy-provider pnpm start   # http://localhost:8601
```

> webpack 4 在 Node 17+ 上必须带 `--openssl-legacy-provider`，否则报
> `digital envelope routines::unsupported`。

## 桌面端

```bash
cd desktop
pnpm install
npx webpack                       # 渲染层
npx electron-builder --win nsis   # 安装包
```

## 许可

保留上游 Scratch / TurboWarp / Bilup 的许可与署名，详见 LICENSE。
