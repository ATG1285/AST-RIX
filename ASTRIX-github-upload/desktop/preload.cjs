const { contextBridge, ipcRenderer } = require('electron')

// The renderer only receives the share origin it is allowed to put in copied
// links. Web builds fall back to window.location.origin when this is absent.
contextBridge.exposeInMainWorld('__AST_RIX_SHARE_ORIGIN__', process.env.AST_RIX_SHARE_ORIGIN || '')

contextBridge.exposeInMainWorld('electronAPI', {
  openExternal: (url) => ipcRenderer.send('open-external', url),
})
