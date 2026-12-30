---
description: How Voltip updates itself, where it keeps its data on each platform, and how to uninstall it.
---

# Updates, uninstall and your data

Use this page to keep Voltip up to date, to find the files it keeps on your computer, and to remove it completely.

## Updates

Voltip updates from inside the app. Under **Settings → About and updates**:

- **Check for updates** looks for a new release once, when you press it. When there is one, the sidebar shows **Update to** and its version: click it to read what is new, then choose **Update now** or **Download in the background**.
- **Automatic updates**, off by default, checks for updates 10 seconds after Voltip starts and every 4 hours while it runs, and downloads a new version in the background. When the download is done, the sidebar shows **Restart to update**: click it to restart Voltip and finish the update. Otherwise the new version is installed the next time you start Voltip. The checks while Voltip runs only download; they never restart it on their own. Version 0.1.7 and earlier check only at start-up.

With automatic updates off, Voltip contacts the update server only when you press **Check for updates**. On Windows and macOS the tray menu has the same command.

On Windows the new version installs in the background without showing the installer, and Voltip opens again when it is done, including when you update from 0.1.6 or earlier. On macOS and Linux the app is replaced in place and restarts.

Before an update installs, Voltip makes an automatic backup of the history, the dictionary, the rules, the scenes and the polish presets; see [Automatic backups](/dictation/history#automatic-backups).

On a Mac, updating from 0.0.6 or earlier asks for the permissions once more; see [Install](/guide/install#macos). From version 0.0.7 every release is signed with the same certificate so that later updates keep the microphone and Accessibility permissions. The first such update, from 0.0.7 to 0.0.8, has not been checked on a real Mac yet.

### What's new <StatusTag status="building" />

This feature comes with the next version of Voltip.

The first time you open the main window after an update, Voltip goes through what the new version adds: the new features are listed by version on the left, and the right shows a screenshot and a sentence on each, with **Open** to go to its page or setting; the last page lists the fixes. Use **Previous** and **Next**, or the ← and → keys, to turn the pages. If you skipped several versions, the dialog covers the latest 3; **Full release notes** in its footer opens the version's release page on GitHub, which lists every change.

<ScreenFigure src="/screens/whats-new-en-light.webp" width="1440" height="900"
  alt="The What's new in Voltip 0.4.1 dialog after an update: What's new, Official Account FirLab and Support Voltip on the left, the first item's screenshot and sentence on the right."
  caption="The new features by version on the left; a screenshot, a sentence and Open on the right." />

- It appears only while you use the main window: while the window is hidden or minimised, a dictation is running or another dialog is open, it waits for later.
- Voltip shows at most one such prompt by itself each day. If the setup guide or another prompt has already appeared that day, What's new appears on a later day.
- Once closed it does not come back by itself; **Settings → About and updates → What's new** shows the latest 5 versions again. A new installation, a downgrade and a version with nothing new for your system show no introduction.
- The content comes with the app and needs no network; only **Full release notes** opens the browser.

### Keychain access on a Mac

Copying a new app over the old one can trigger keychain prompts even when both have the same signing certificate. During an in-app update, Voltip hands the device identity and service keys to the verified new build. It waits for the new build to write and read back its own items before installing. If the handover fails, the old app keeps running.

### Updating from a local file

The [Mac update commands](/reference/cli#installing-a-signed-update-on-a-mac) perform the same handover. Automatic updates still require a newer version.

### On an Android phone

On the phone, updates are under **Settings → About and updates**, and how they work depends on where the app came from:

- Installed from Google Play, it is updated by Google Play. **Open in Google Play**, under **Updated by Google Play**, opens its page there.
- Installed from a GitHub release, **Check for updates**, under **Updates**, looks for the latest release on this site and then on GitHub. When there is a newer one, **Download the new version** downloads its installer in the browser; open it when it is done to update. Your pairing, settings and history are kept. **Check automatically**, off by default, checks each time Voltip starts.

The first time you open the **Talk** page after an update, the phone also goes through the new version's features for the phone; swipe to turn the pages, see [What's new](#what-s-new).

Android only installs an update signed like the version you have. When this site cannot be reached, Voltip asks GitHub, which answers a limited number of queries per hour from each network address; when the message says so, try again later.

Voltip 0.0.50 does not check for updates, and its **About** page has no **Updates** section. Google Play updates a copy it installed; for a copy from a GitHub release, download `Voltip_<version>_android_arm64.apk` from the new release and open it: it installs over the old version. Voltip 0.0.49 and earlier find the new version with **Check for updates** as above.

### When the relay asks for an update

The relay between phones and computers may ask for a newer Voltip. When a version is too old, the relay status in the computer's sidebar shows **Update needed** with the version required, and its button updates to the new version or checks for updates; the phone's pairing page shows **Update Voltip**, and paired computers read *Cannot connect · update this phone*. Until the update, pairing is not possible and paired devices cannot reconnect; dictation is not affected. Open Voltip again after the update and everything resumes. Versions 0.1.9 and earlier say that the version is not compatible and ask for an update when you pair.

### If a check fails

The text after **Update failed** names the cause, for example that the connection timed out, was refused or could not be secured. Voltip gives up when a connection to the update server takes longer than 15 seconds to open, or when the server sends nothing for 30 seconds.

Voltip looks for updates on this site first and downloads them from here; this site serves the same files as the GitHub release, and Voltip checks every package against its signature before installing it. When this site cannot be reached, Voltip asks GitHub instead. Update checks and downloads go through the [proxy](/recognition/cloud#network-proxy) set under **Settings → Connections → Network proxy**: the system's by default, or a proxy server you enter. Voltip 0.1.3 and earlier do not use the proxy set in the Windows or macOS settings and read only environment variables such as `HTTPS_PROXY`.

Voltip 0.0.52 and earlier ask GitHub only.

## Startup and closing

On Windows or Linux, open **Settings** › **General and appearance** › **Startup and closing**. You can choose what happens at sign-in and what happens when you close the main window independently.

- **Start Voltip at sign-in** is off by default. Turn it on for your account on this computer. You can also choose **Hide the window at sign-in**. Waiting in the background leaves the microphone idle.
- Under **When I close the main window**, choose **Keep running** to continue dictating after you close it. **Quit** also stops the dictation shortcuts. Closing the settings window only dismisses settings.
- To stop the current task and exit now, choose **Quit Voltip** and confirm. You can also quit from the tray menu.

<ScreenFigure src="/screens/startup-en-light.webp" width="1440" height="900"
  alt="Start Voltip at sign-in and Hide the window at sign-in are on. Keep running is selected."
  caption="Choose how to start and how to close the window separately. Quit Voltip at the top right exits once." />

### Finding the window again on Linux

After an upgrade, closing the window still quits Voltip. On a new installation with a working tray icon, Voltip defaults to staying in the background. Open the window, go to settings or quit from the tray menu.

Some desktops have no tray. If your app launcher can restore the window, Voltip explains how before you allow it to hide. Open Voltip again from that launcher to bring back the same window. With no reliable way back, **Keep running** minimises the window and signing in shows it. The setup guide stays visible on first use.

If you move the portable app or AppImage and see a warning about its path, turn **Start Voltip at sign-in** off and on. If the system has disabled the entry, you can enable it in your system's startup settings.

## Where your data is kept

Settings, the history, the dictionary, the rules, the scenes, the kept recordings and the downloaded models are stored in one folder per user:

| Platform | Folder |
| --- | --- |
| Windows | `%APPDATA%\voltip\Voltip\data` |
| macOS | `~/Library/Application Support/dev.voltip.Voltip` |
| Linux | `~/.local/share/voltip` |

By default the models are in the `models` folder inside it and usually account for most of its size; they can move to another drive, see [Where the models are saved](/recognition/local#where-the-models-are-saved). Deleting a model from the Speech models page removes its files. The kept recordings are in the `audio-cache` folder, 200 MB at most by default; delete them under **Settings → Privacy and data**, in **Recordings**, see [Recognise or polish again](/dictation/history#recognise-or-polish-again). The automatic backups are in the `backups` folder unless you chose another one, see [Automatic backups](/dictation/history#automatic-backups). The app log is in the `logs` folder, 14 days and 8 MB at most, see [App log](/privacy#app-log).

Keys for cloud providers and this computer's device identity are kept in the system keychain — Windows Credential Manager, the macOS keychain, or the Secret Service on Linux — under entries whose names begin with `dev.voltip.desktop`.

## Uninstall

1. Turn off sign-in startup if enabled. Choose **Quit Voltip** or use [`--quit`](/reference/cli) to exit the app.
2. Remove the app:
   - **Windows**: Settings → Apps → Installed apps → Voltip → Uninstall. For the portable version, delete its folder.
   - **macOS**: move Voltip from Applications to the Trash.
   - **Linux, .deb**: `sudo apt remove voltip`.
   - **Linux, AppImage**: delete `~/.local/bin/Voltip.AppImage` and `~/.local/share/applications/voltip.desktop`.
3. To remove your data as well, delete the folder listed above, and the keychain entries whose names begin with `dev.voltip.desktop`. When the models or the automatic backups are saved elsewhere, delete those folders too.
