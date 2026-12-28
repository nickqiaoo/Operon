const { app, BrowserWindow, ipcMain } = require("electron");
const fs = require("node:fs");
const path = require("node:path");

app.commandLine.appendSwitch("force-renderer-accessibility");
app.commandLine.appendSwitch("disable-renderer-backgrounding");

function argumentValue(name) {
  const prefix = `${name}=`;
  const inline = process.argv.find((argument) => argument.startsWith(prefix));
  if (inline) return inline.slice(prefix.length);
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

// Electron reports an uncaught error in a dialog, which takes the foreground
// from the windows under test. Fail in the output instead, where the test shows it.
process.on("uncaughtException", (error) => {
  console.error(error);
  app.exit(1);
});

const title = argumentValue("--title") ?? "Operon CUA Electron Fixture";
app.setName(title);

const statePath = argumentValue("--state-file");
if (!statePath) {
  throw new Error("Electron fixture requires --state-file");
}

function writeState(rendererState = {}) {
  const payload = {
    pid: process.pid,
    ready: true,
    ...rendererState,
  };
  const temporaryPath = `${statePath}.tmp`;
  try {
    fs.writeFileSync(temporaryPath, JSON.stringify(payload), "utf8");
    fs.renameSync(temporaryPath, statePath);
  } catch (error) {
    // Windows does not replace a file while the test is reading it. The page
    // reports again in 50 ms.
    if (!["EPERM", "EACCES", "EBUSY"].includes(error.code)) throw error;
  }
}

ipcMain.on("fixture-state", (_event, state) => {
  writeState(state);
});

app.whenReady().then(async () => {
  const window = new BrowserWindow({
    width: 760,
    height: 680,
    // All of it on the 1024x768 screen of a CI machine: input at a point off the
    // screen goes nowhere. The one in front leaves a strip of the other visible.
    x: process.argv.includes("--in-front") ? 240 : 40,
    y: 20,
    show: false,
    // A point in the page is then the same point in a screenshot of the window.
    frame: false,
    title,
    backgroundColor: "#f7f9fc",
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      preload: path.join(__dirname, "preload.cjs"),
    },
  });
  // The page has a title of its own, which would replace this one.
  window.on("page-title-updated", (event) => event.preventDefault());
  await window.loadFile(path.join(__dirname, "index.html"));
  if (process.argv.includes("--in-front")) {
    window.show();
    window.focus();
    app.focus({ steal: true });
  } else {
    window.showInactive();
  }
});

app.on("window-all-closed", () => app.quit());
