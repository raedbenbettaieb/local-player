const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('host', {
  initial: () => ipcRenderer.invoke('initial-file'),
  describe: (file) => ipcRenderer.invoke('describe', file),
  pickVideo: () => ipcRenderer.invoke('pick-video'),
  pickSubtitle: (videoPath) => ipcRenderer.invoke('pick-subtitle', videoPath),
  readSubtitle: (file) => ipcRenderer.invoke('read-subtitle', file),
  thumbnail: (file) => ipcRenderer.invoke('thumbnail', file),
  reveal: (file) => ipcRenderer.invoke('reveal', file),
  makeDefault: () => ipcRenderer.invoke('make-default'),
  pathOf: (file) => webUtils.getPathForFile(file),
  onOpen: (fn) => ipcRenderer.on('open-file', (_e, file) => fn(file)),
});
