# Quick Launcher

A small GNOME Shell extension for starting apps and switching windows from the keyboard. A search
box opens on the screen of the window you are working in; type a few letters, press
<kbd>Enter</kbd>. GNOME Shell 50, Wayland.

![Searching for "text": the running Text Editor, a new window of it, its open window, and other apps](docs/launcher.png)

- Finds **apps** (name, keywords, generic name, command) and **open windows** (title, app, workspace).
  Letters in order are enough: `txed` finds Text Editor.
- An app that is already open has two rows: **running** switches to its window (on its workspace,
  brought to the front and focused) and **new window** opens another one. An app that is not open
  has one row that starts it.
- New windows open on the screen the launcher was on.
- With nothing typed, your most used apps come first.
- <kbd>↑</kbd> <kbd>↓</kbd> (also <kbd>Tab</kbd>, <kbd>Ctrl</kbd>+<kbd>N</kbd>/<kbd>P</kbd>) move,
  <kbd>Enter</kbd> or a click picks, <kbd>Esc</kbd> or a click outside closes.

A second shortcut opens the same box with **open windows only**, on all workspaces, most recently
used first:

![The window list: windows of four apps, one on the workspace "Writing"](docs/windows.png)

On a **window row**, <kbd>→</kbd> opens a small menu next to the name:

![The action menu on a window row: Close, Bring here, Kill](docs/actions.png)

- **Close** asks the window to close, like its own close button (an app may still ask to save first).
- **Bring here** moves the window to your current workspace and to the screen the launcher is on,
  and focuses it: the opposite of picking the row, which takes you to the window.
- **Kill** ends the window's process at once (SIGKILL). Every other window of that process goes with
  it: all GNOME Terminal windows share one process, and so do the windows of most browsers.

<kbd>←</kbd>/<kbd>→</kbd> move between the buttons, <kbd>Enter</kbd> or a click runs one,
<kbd>←</kbd> on the first button or <kbd>Esc</kbd> folds the menu. <kbd>→</kbd> opens the menu only with
the text cursor at the end of the search text; elsewhere it moves the cursor. After Close and Kill the
launcher stays open and the window leaves the list, so you can close several in a row. App rows have
no menu.

## Shortcuts

| Action | Default | keyd line (CapsLock as layer `nav`) | Gives |
|---|---|---|---|
| Apps and windows | <kbd>Super</kbd>+<kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>Z</kbd> | `[nav]` and `[nav+alt]` `z = M-C-A-z` | <kbd>Caps</kbd>+<kbd>Z</kbd> or <kbd>Caps</kbd>+<kbd>Alt</kbd>+<kbd>Z</kbd> |
| Windows only | <kbd>Super</kbd>+<kbd>W</kbd> | – | – |
| Close the selected window (launcher open) | <kbd>Super</kbd>+<kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>W</kbd> | `[nav]` `w = M-C-A-w` | <kbd>Caps</kbd>+<kbd>W</kbd> |

The first default is awkward on purpose: it is meant to be sent by a key remapper such as
[keyd](https://github.com/rvaiya/keyd) (`capslock = layer(nav)` in `[main]`). keyd names keys by
their place on a US keyboard, so on a German (QWERTZ) keyboard the line is `y = M-C-A-y`.
Pressing either shortcut while the box is open switches between the two lists.

## Install

From the [release](https://github.com/the16thpythonist/gnome-quick-launcher/releases):

```bash
gnome-extensions install quick-launcher@the16thpythonist.github.io.shell-extension.zip
```

or from source:

```bash
git clone https://github.com/the16thpythonist/gnome-quick-launcher
cd gnome-quick-launcher
make install
```

GNOME Shell picks up a new extension at the next login. Then enable it in the Extensions app.

## Settings

No settings window; use `gsettings`:

```bash
S="gsettings --schemadir ~/.local/share/gnome-shell/extensions/quick-launcher@the16thpythonist.github.io/schemas"
$S set org.gnome.shell.extensions.quick-launcher show-launcher "['<Super>space']"  # shortcut
$S set org.gnome.shell.extensions.quick-launcher show-windows "['<Super>w']"       # windows-only shortcut
$S set org.gnome.shell.extensions.quick-launcher close-window "['<Super>q']"        # close the selected window
$S set org.gnome.shell.extensions.quick-launcher max-rows 10                       # rows shown at once
$S set org.gnome.shell.extensions.quick-launcher follow-focus false                # leave new windows where GNOME puts them
```

## Tests

```bash
make test   # throwaway headless GNOME Shell with two screens and real GTK windows
make docs   # retakes the pictures above
```

## Licence

GPL-2.0-or-later.
