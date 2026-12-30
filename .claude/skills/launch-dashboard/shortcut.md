# Desktop shortcut (only if they want one)

The shortcut opens the dashboard page; it doesn't start the app (`/launch-dashboard` does that).
Use their port if it isn't 4321. Nothing goes into the repo. To remove the shortcut later, delete
the file.

## Windows
Create `MF Compass.url` on the Desktop. Find the real Desktop folder first, because it may be
inside OneDrive. In PowerShell, `[Environment]::GetFolderPath('Desktop')` gives it. Contents:

```
[InternetShortcut]
URL=http://localhost:4321/
```

## macOS
Create `~/Desktop/MF Compass.webloc`:

```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>URL</key><string>http://localhost:4321/</string></dict></plist>
```

## Linux
Create `mf-compass.desktop` in the Desktop folder (`xdg-user-dir DESKTOP` gives its path):

```
[Desktop Entry]
Type=Link
Name=MF Compass
URL=http://localhost:4321/
Icon=applications-internet
```

Some desktops need them to right-click it once and choose "Allow Launching".
