const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("market", {
  getState: () => ipcRenderer.invoke("market:get-state"),
  getSidoOptions: () => ipcRenderer.invoke("market:get-sido-options"),
  getSigunguOptions: (sido) => ipcRenderer.invoke("market:get-sigungu-options", sido),
  addWatchRegion: (region) => ipcRenderer.invoke("market:add-watch-region", region),
  removeWatchRegion: (regionKey) => ipcRenderer.invoke("market:remove-watch-region", regionKey),
  refreshAll: () => ipcRenderer.invoke("market:refresh-all"),
  refreshRegion: (regionKey) => ipcRenderer.invoke("market:refresh-region", regionKey),
  setLookbackDays: (days) => ipcRenderer.invoke("market:set-lookback-days", days),
  subscribe: (listener) => {
    const wrapped = (_event, state) => listener(state);
    ipcRenderer.on("market:state-updated", wrapped);

    return () => {
      ipcRenderer.removeListener("market:state-updated", wrapped);
    };
  }
});
