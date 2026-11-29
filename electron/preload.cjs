const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('overlayApp', {
  isElectron: true,
  toggleOverlay: () => ipcRenderer.send('overlay-toggle'),
  closeOverlay: () => ipcRenderer.send('overlay-close'),
  resizeStart: () => ipcRenderer.send('overlay-resize-start'),
  resizeMove: (dx, dy) => ipcRenderer.send('overlay-resize-move', { dx, dy }),
  resizeEnd: () => ipcRenderer.send('overlay-resize-end'),
  setClickThrough: (enabled) => ipcRenderer.send('overlay-clickthrough', enabled),
  getClickThrough: () => ipcRenderer.invoke('overlay-clickthrough-get'),
});
