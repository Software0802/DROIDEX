const { app, BrowserWindow } = require('electron');

app.setPath('userData', process.env.DROIDEX_USER_DATA_DIR);
app.dock?.hide();
app.whenReady().then(() => {
  const window = new BrowserWindow({
    width: 1440,
    height: 900,
    show: false,
    webPreferences: { backgroundThrottling: false },
  });
  window.loadURL('about:blank');
});
