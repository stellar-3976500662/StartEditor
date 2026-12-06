const {contextBridge, ipcRenderer} = require('electron');

contextBridge.exposeInMainWorld('builder', {
    env: () => ipcRenderer.invoke('env'),
    start: (options) => ipcRenderer.invoke('start', options),
    chooseOut: () => ipcRenderer.invoke('choose-out'),
    saveSelection: (selected) => ipcRenderer.invoke('save-selection', selected),
    saveOut: (outDir) => ipcRenderer.invoke('save-out', outDir),
    stop: () => ipcRenderer.invoke('stop'),
    openOut: () => ipcRenderer.invoke('open-out'),
    onLine: (fn) => ipcRenderer.on('line', (event, line) => fn(line)),
    onExit: (fn) => ipcRenderer.on('exit', (event, code) => fn(code)),
    onFatal: (fn) => ipcRenderer.on('fatal', (event, message) => fn(message))
});
