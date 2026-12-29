// 仅在显式提供隔离 D-Bus 和临时密钥环的 Linux 验收中加载。
// Playwright 的 Electron loader 强制选择 basic。保留应用对明文后端的拒绝逻辑。
const { app } = module.require('electron')
if (process.platform !== 'linux' || process.env.FOLIOPAIR_E2E_PRIVATE_KEYRING !== '1' ||
    !process.env.DBUS_SESSION_BUS_ADDRESS || !process.env.GNOME_KEYRING_CONTROL) {
  throw new Error('Linux 加密验收需要独立的 D-Bus 会话和临时密钥环。')
}
app.commandLine.removeSwitch('password-store')
app.commandLine.removeSwitch('use-mock-keychain')
app.commandLine.appendSwitch('password-store', 'gnome-libsecret')
