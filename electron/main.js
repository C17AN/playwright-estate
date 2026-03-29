const path = require("node:path");
const { app, BrowserWindow, ipcMain } = require("electron");
const { RealEstateService } = require("./real-estate-service");

let mainWindow;
let marketService;

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 940,
    minWidth: 1180,
    minHeight: 760,
    backgroundColor: "#081018",
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  if (process.env.VITE_DEV_SERVER_URL) {
    mainWindow.loadURL(process.env.VITE_DEV_SERVER_URL);
  } else {
    mainWindow.loadFile(path.join(__dirname, "..", "dist", "index.html"));
  }
}

function broadcastState() {
  if (!mainWindow || mainWindow.isDestroyed() || !marketService) {
    return;
  }

  mainWindow.webContents.send("market:state-updated", marketService.getState());
}

function registerIpcHandlers() {
  ipcMain.handle("market:get-state", async () => marketService.getState());
  ipcMain.handle("market:get-sido-options", async () => marketService.getSidoOptions());
  ipcMain.handle("market:get-sigungu-options", async (_, sido) => marketService.getSigunguOptions(sido));
  ipcMain.handle("market:add-watch-region", async (_, region) => marketService.addWatchRegion(region));
  ipcMain.handle("market:remove-watch-region", async (_, regionKey) => marketService.removeWatchRegion(regionKey));
  ipcMain.handle("market:refresh-all", async () => marketService.refreshAll({ reason: "manual" }));
  ipcMain.handle("market:refresh-region", async (_, regionKey) => marketService.refreshRegion(regionKey, { reason: "manual" }));
  ipcMain.handle("market:set-lookback-days", async (_, days) => marketService.setLookbackDays(days));
}

app.whenReady().then(async () => {
  marketService = new RealEstateService({
    userDataPath: app.getPath("userData")
  });

  marketService.on("updated", broadcastState);

  registerIpcHandlers();
  await marketService.init();
  createWindow();

  marketService.refreshAll({ reason: "startup" }).catch(() => {
    broadcastState();
  });

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});

app.on("before-quit", async () => {
  if (marketService) {
    await marketService.shutdown();
  }
});
