// DMX-styring som Windows-program: starter serveren, viser vinduet og lægger et ikon ved uret.
const { app, BrowserWindow, Tray, Menu, nativeImage, shell, dialog, clipboard, Notification } = require('electron');
const path = require('path');
const fs = require('fs');

// Kun én kørende kopi (ellers kæmper de om porten og donglen)
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  // Data i brugerens AppData-mappe, ikke i programmappen
  process.env.DMX_DATA_DIR = path.join(app.getPath('userData'), 'data');
  app.setAppUserModelId('DMX-styring');

  const ICON = path.join(__dirname, '..', 'build', 'icon.png');
  const startHidden = process.argv.includes('--hidden');
  let win = null;
  let tray = null;
  let quitting = false;
  let server = null;
  let toldAboutTray = false;

  const url = () => `http://localhost:${server.PORT}`;

  function showWindow() {
    if (!win) createWindow();
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  }

  function createWindow() {
    win = new BrowserWindow({
      width: 1400, height: 900, minWidth: 820, minHeight: 560,
      title: 'DMX-styring', icon: ICON, backgroundColor: '#0f1115',
      autoHideMenuBar: true, show: false,
      webPreferences: { contextIsolation: true, sandbox: true },
    });
    win.removeMenu();
    win.loadURL(url());
    win.once('ready-to-show', () => { if (!startHidden) win.show(); });

    // Links til andre sider åbnes i den almindelige browser
    win.webContents.setWindowOpenHandler(({ url: target }) => {
      if (!target.startsWith(url())) shell.openExternal(target);
      return { action: 'deny' };
    });
    win.webContents.on('will-navigate', (e, target) => {
      if (!target.startsWith(url())) { e.preventDefault(); shell.openExternal(target); }
    });

    // Luk = skjul. Lyset bliver ved med at køre, indtil man vælger Afslut.
    win.on('close', (e) => {
      if (quitting) return;
      e.preventDefault();
      win.hide();
      if (!toldAboutTray && Notification.isSupported()) {
        toldAboutTray = true;
        new Notification({ title: 'DMX-styring kører stadig', body: 'Lyset styres videre i baggrunden. Højreklik på ikonet ved uret for at afslutte.', icon: ICON }).show();
      }
    });
  }

  function buildTrayMenu() {
    const ips = server.lanIps();
    const login = app.getLoginItemSettings();
    const companionPkg = path.join(process.resourcesPath || '', 'companion-module', 'dmx-styring-0.1.0.tgz');
    return Menu.buildFromTemplate([
      { label: 'Åbn DMX-styring', click: showWindow },
      { label: 'Åbn i browseren', click: () => shell.openExternal(url()) },
      {
        label: 'Adresse til telefon/iPad',
        submenu: ips.length
          ? ips.map((ip) => ({ label: `http://${ip}:${server.PORT}  (kopiér)`, click: () => clipboard.writeText(`http://${ip}:${server.PORT}`) }))
          : [{ label: 'Ikke på et netværk', enabled: false }],
      },
      { type: 'separator' },
      {
        label: 'Start med Windows', type: 'checkbox', checked: login.openAtLogin,
        click: (item) => { app.setLoginItemSettings({ openAtLogin: item.checked, args: ['--hidden'] }); tray.setContextMenu(buildTrayMenu()); },
      },
      { label: 'Åbn datamappen', click: () => shell.openPath(process.env.DMX_DATA_DIR) },
      fs.existsSync(companionPkg) ? { label: 'Vis Companion-modulet', click: () => shell.showItemInFolder(companionPkg) } : null,
      { type: 'separator' },
      { label: 'Afslut DMX-styring', click: () => { quitting = true; app.quit(); } },
    ].filter(Boolean));
  }

  function createTray() {
    const img = nativeImage.createFromPath(ICON).resize({ width: 16, height: 16 });
    tray = new Tray(img);
    tray.setToolTip(`DMX-styring – ${url()}`);
    tray.setContextMenu(buildTrayMenu());
    tray.on('click', showWindow);
    tray.on('right-click', () => tray.setContextMenu(buildTrayMenu()));
  }

  app.on('second-instance', showWindow);

  app.whenReady().then(async () => {
    try {
      server = require('../server');
      await server.ready;
    } catch (err) {
      dialog.showErrorBox('DMX-styring kunne ikke starte', String(err?.message || err));
      app.exit(1);
      return;
    }
    createTray();
    if (startHidden) toldAboutTray = true; // ved autostart: vis ikke vinduet og ingen besked
    createWindow();
  });

  // Programmet lukker ikke, når vinduet lukkes (det kører videre ved uret)
  app.on('window-all-closed', () => {});

  let closing = false;
  app.on('before-quit', (e) => {
    quitting = true;
    if (closing || !server) return;
    e.preventDefault();
    closing = true;
    server.closeOutputs().finally(() => app.exit(0));
  });
}
