// Lets the side panel ask for a real file drag, and nothing else. The main process looks the files up itself.
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("resellDesktop", {
  dragPhotos: (draftId, index) => ipcRenderer.send("drag-photos", String(draftId), index === null ? null : Number(index)),
  pickFolder: (from) => ipcRenderer.invoke("pick-folder", String(from)),
});
