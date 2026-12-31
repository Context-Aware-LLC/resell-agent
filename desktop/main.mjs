import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { app, BrowserWindow, dialog, ipcMain, nativeImage, screen, shell } from "electron";

const here = dirname(fileURLToPath(import.meta.url));

/** @type {BrowserWindow | null} */
let mainWindow = null;
/** The side panel: an item to copy and drag from, kept over the browser. @type {BrowserWindow | null} */
let panelWindow = null;
/** @type {{ url: string, photoPaths(draftId: string): string[], openExtension(): Promise<number>, openPhone(): Promise<number>, close(): Promise<void> } | null} */
let gui = null;
let stopping = false;

function applyEnvFile(filePath) {
  if (!existsSync(filePath)) return;
  const text = readFileSync(filePath, "utf8");
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    let value = trimmed.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    // The .env file is the desktop app's config: it overrides whatever the
    // launching shell happened to carry (a stale key there caused 401s).
    process.env[key] = value;
  }
}

function isAppUrl(url) {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "http:" && (parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost");
  } catch {
    return false;
  }
}

function isPanelUrl(url) {
  if (!gui || !URL.canParse(url)) return false;
  const parsed = new URL(url);
  return parsed.origin === new URL(gui.url).origin && parsed.pathname === "/panel";
}

/** Down the right edge of the screen the app is on. */
function panelOptions(owner) {
  const { x, y, width, height } = screen.getDisplayMatching(owner.getBounds()).workArea;
  const panelWidth = 360;
  return {
    x: x + width - panelWidth,
    y,
    width: panelWidth,
    height,
    minWidth: 280,
    minHeight: 400,
    alwaysOnTop: true,
    autoHideMenuBar: true,
    icon: join(here, process.platform === "win32" ? "icon.ico" : "icon.png"),
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false,
      preload: join(here, "panel-preload.cjs"),
    },
  };
}

function setUpPanel(win) {
  panelWindow = win;
  win.on("closed", () => {
    if (panelWindow === win) panelWindow = null;
  });
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("will-navigate", (event, target) => {
    if (!isPanelUrl(target)) event.preventDefault();
  });
}

ipcMain.on("drag-photos", (event, draftId, index) => {
  if (!gui || event.sender !== panelWindow?.webContents) return;
  const paths = gui.photoPaths(draftId);
  const files = index === null ? paths : paths.slice(index, index + 1);
  if (!files.length) return;
  const photo = nativeImage.createFromPath(files[0]);
  const icon = photo.isEmpty() ? nativeImage.createFromPath(join(here, "icon.png")) : photo;
  event.sender.startDrag({ file: files[0], files, icon: icon.resize({ width: 96 }) });
});

ipcMain.handle("pick-folder", async (event, from) => {
  if (!mainWindow || event.sender !== mainWindow.webContents) return null;
  const { canceled, filePaths } = await dialog.showOpenDialog(mainWindow, { defaultPath: from, properties: ["openDirectory", "createDirectory"] });
  return canceled ? null : filePaths[0];
});

async function openExternalHttps(url) {
  if (url.startsWith("https:")) await shell.openExternal(url);
}

function createWindow(url) {
  const win = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 900,
    minHeight: 640,
    title: "resell·agent",
    icon: join(here, process.platform === "win32" ? "icon.ico" : "icon.png"),
    backgroundColor: "#F6F2F5",
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false,
      preload: join(here, "panel-preload.cjs"),
    },
  });
  win.once("ready-to-show", () => win.show());
  win.webContents.setWindowOpenHandler(({ url: target }) => {
    if (isPanelUrl(target)) return { action: "allow", overrideBrowserWindowOptions: panelOptions(win) };
    void openExternalHttps(target);
    return { action: "deny" };
  });
  win.webContents.on("did-create-window", setUpPanel);
  win.webContents.on("will-navigate", (event, target) => {
    if (isAppUrl(target)) return;
    event.preventDefault();
    void openExternalHttps(target);
  });
  void win.loadURL(url);
  return win;
}

async function stopGui() {
  if (!gui) return;
  const handle = gui;
  gui = null;
  await handle.close().catch(() => undefined);
}

async function boot() {
  app.setName("Resell Agent");
  const userData = app.getPath("userData");
  if (!process.env.GUI_DATA_DIR) process.env.GUI_DATA_DIR = join(userData, "gui-data");
  applyEnvFile(join(userData, ".env"));
  if (!app.isPackaged) applyEnvFile(join(process.cwd(), ".env"));

  const guiModuleUrl = pathToFileURL(join(here, "..", "dist", "gui.js")).href;
  const { startGui } = await import(guiModuleUrl);
  gui = await startGui(0, { trash: (path) => shell.trashItem(path) });
  // Without its port only the browser panel is missing, so the app still opens.
  await gui.openExtension().catch((error) => console.warn(`The browser panel cannot reach this app: ${error.message}`));
  // The page says so when it cannot receive.
  await gui.openPhone().catch(() => undefined);
  mainWindow = createWindow(gui.url);
  mainWindow.on("closed", () => {
    mainWindow = null;
    panelWindow?.close();
  });
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });
  app.whenReady().then(() => boot()).catch(async (error) => {
    await dialog.showErrorBox("resell·agent", String(error instanceof Error ? error.message : error));
    app.quit();
  });
  app.on("window-all-closed", () => {
    app.quit();
  });
  app.on("before-quit", (event) => {
    if (stopping || !gui) return;
    event.preventDefault();
    stopping = true;
    void stopGui().finally(() => app.quit());
  });
}
