// SPDX-License-Identifier: GPL-2.0-or-later
//
// Quick Launcher: Super+Ctrl+Alt+Z (keyd: Caps+Alt+Z) opens a small search box on the screen of the
// focused window. It finds installed apps and open windows. A running app has
// two rows: 'running' switches to its window, 'new window' opens another one.
// Super+W opens the same box with windows only. On a window row, Right opens
// a small action menu (Close, Bring here, Kill); Caps+W closes the window.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

import {scoreFields, tokenize} from './search.js';
import {isShortcut} from './util.js';

const ICON_SIZE = 28;
const MAX_RESULTS = 60;
const FOLLOW_TIMEOUT = 15;   // s to wait for the window of a started app

// The menu Right opens on a window row. Kill sits last, away from the
// button the menu starts on.
const ACTIONS = [
    {id: 'close', label: 'Close', icon: 'window-close-symbolic'},
    {id: 'here', label: 'Bring here', icon: 'focus-windows-symbolic'},
    {id: 'kill', label: 'Kill', icon: 'process-stop-symbolic'},
];
const SHELL_PID = new Gio.Credentials().get_unix_pid();

// ---------------------------------------------------------------- items

function workspaceLabel(index) {
    const names = new Gio.Settings({schema_id: 'org.gnome.desktop.wm.preferences'})
        .get_strv('workspace-names');
    return names[index] || `Workspace ${index + 1}`;
}

function collectApps() {
    const appSys = Shell.AppSystem.get_default();
    const ranks = new Map(Shell.AppUsage.get_default().get_most_used()
        .map((app, i) => [app.get_id(), i]));
    const seen = new Set();
    const apps = [];
    for (const info of appSys.get_installed()) {
        const id = info.get_id();
        if (!id || seen.has(id) || !info.should_show())
            continue;
        const app = appSys.lookup_app(id);
        if (!app)
            continue;
        seen.add(id);
        const exec = (info.get_executable?.() ?? '').split('/').pop();
        apps.push({
            kind: 'app',
            app,
            name: app.get_name() ?? id,
            rank: ranks.get(id) ?? Infinity,
            fields: [
                [app.get_name() ?? '', 1],
                [info.get_generic_name?.() ?? '', 0.7],
                ...(info.get_keywords?.() ?? []).map(k => [k, 0.7]),
                [exec, 0.6],
                [id.replace(/\.desktop$/, ''), 0.5],
            ],
        });
    }
    apps.sort((a, b) => a.rank - b.rank || a.name.localeCompare(b.name));
    return apps;
}

// The Desktop Icons (DING) extension draws the desktop with ordinary windows;
// they only get hidden from window lists a moment after they appear.
function isDesktopIcons(win) {
    const title = win.get_title() ?? '';
    return win.get_window_type() === Meta.WindowType.DESKTOP ||
        (win.get_wm_class() ?? '').startsWith('com.rastersoft.ding') ||
        title.startsWith('@!') || /^Desktop Icons \d+$/.test(title);
}

function collectWindows() {
    const tracker = Shell.WindowTracker.get_default();
    const current = global.workspace_manager.get_active_workspace_index();
    const focused = global.display.get_focus_window();
    // Most recently used first, all workspaces; the focused window goes last,
    // so the top row is the window you were in before.
    const windows = global.display.get_tab_list(Meta.TabList.NORMAL, null)
        .filter(w => !w.skip_taskbar && !isDesktopIcons(w));
    windows.sort((a, b) => (a === focused) - (b === focused));
    return windows.map((window, i) => {
        const app = tracker.get_window_app(window);
        const ws = window.get_workspace()?.index() ?? current;
        const appName = app?.get_name() ?? '';
        const where = window.is_on_all_workspaces() || ws === current ? '' : workspaceLabel(ws);
        return {
            kind: 'window',
            window,
            app,
            name: window.get_title() || appName,
            tag: [appName, where].filter(Boolean).join(' · '),
            recency: i / Math.max(1, windows.length),
            fields: [
                [window.get_title() ?? '', 1],
                [appName, 0.8],
                [where, 0.5],
            ],
        };
    });
}

/**
 * Filters and orders the items for a query.
 *
 * @param {object[]} apps - from collectApps
 * @param {object[]} windows - from collectWindows
 * @param {string} query - text in the search box
 * @param {string} mode - 'all' or 'windows'
 * @returns {object[]}
 */
export function rank(apps, windows, query, mode) {
    const tokens = tokenize(query);
    if (tokens.length === 0) {
        return (mode === 'windows' ? windows : apps.flatMap(appRows))
            .slice(0, MAX_RESULTS);
    }

    const scored = [];
    const n = apps.length || 1;
    if (mode === 'all') {
        for (const item of apps) {
            const s = scoreFields(tokens, item.fields);
            if (s > 0) {
                const bonus = item.rank < n ? 8 * (1 - item.rank / n) : 0;
                // 'running' first, its 'new window' row right below.
                appRows(item).forEach((row, i) => scored.push({item: row, s: s + bonus - i * 0.01, kind: 0}));
            }
        }
    }
    for (const item of windows) {
        const s = scoreFields(tokens, item.fields);
        if (s > 0)
            scored.push({item, s: s + 5 * (1 - item.recency) - (mode === 'all' ? 3 : 0), kind: 1});
    }
    scored.sort((a, b) => b.s - a.s || a.kind - b.kind || a.item.name.localeCompare(b.item.name));
    return scored.slice(0, MAX_RESULTS).map(x => x.item);
}

/**
 * The rows for one app. A running app gets two: 'running' switches to its
 * window, 'new window' opens another one. An app that is not running gets one
 * row that starts it.
 *
 * @param {object} item - from collectApps
 * @returns {object[]}
 */
function appRows(item) {
    if (item.app.state !== Shell.AppState.RUNNING)
        return [{...item, action: 'start', tag: ''}];
    return [
        {...item, action: 'switch', tag: 'running'},
        {...item, action: 'new', tag: 'new window'},
    ];
}

/**
 * SIGKILL to the process that owns a window, and so to all its other windows
 * (one process can hold many, e.g. every GNOME Terminal window).
 *
 * @param {Meta.Window} win - the window
 */
function killWindow(win) {
    const pid = win.get_pid();
    if (pid > 0 && pid !== SHELL_PID) {
        try {
            Gio.Subprocess.new(['kill', '-KILL', String(pid)], Gio.SubprocessFlags.STDERR_SILENCE);
            return;
        } catch (e) {
            console.warn(`Quick Launcher: kill ${pid}: ${e.message}`);
        }
    }
    // No process id: let Mutter cut the client off.
    if (pid !== SHELL_PID)
        win.kill();
}

// ---------------------------------------------------------------- the box

class Launcher {
    constructor(settings, mode, monitorIndex, onClosed, onActivate) {
        this._settings = settings;
        this._mode = mode;
        this._onClosed = onClosed;
        this._onActivate = onActivate;
        this._signals = [];
        this._closed = false;
        this._selected = 0;
        this._offset = 0;
        this._menu = -1;     // focused button of the action menu, -1 = folded
        this._items = [];
        this._apps = mode === 'all' ? collectApps() : [];
        this._windows = collectWindows();
        this.monitorIndex = monitorIndex;

        // Invisible layer over everything: a click outside the box closes it.
        this._backdrop = new St.Widget({
            reactive: true,
            x: 0,
            y: 0,
            width: global.stage.width,
            height: global.stage.height,
        });
        this._backdrop.connect('button-press-event', (_a, event) => {
            if (!this._inBox(event))
                this.close();
            return Clutter.EVENT_STOP;
        });
        Main.layoutManager.uiGroup.add_child(this._backdrop);

        this._box = new St.BoxLayout({
            style_class: 'quick-launcher-box',
            orientation: Clutter.Orientation.VERTICAL,
            reactive: true,
            opacity: 0,
        });
        this._entry = new St.Entry({
            style_class: 'quick-launcher-entry',
            hint_text: mode === 'windows' ? 'Switch to window…' : 'Search apps and windows…',
            can_focus: true,
            x_expand: true,
        });
        this._box.add_child(this._entry);
        this._list = new St.BoxLayout({
            style_class: 'quick-launcher-list',
            orientation: Clutter.Orientation.VERTICAL,
        });
        this._box.add_child(this._list);
        this._backdrop.add_child(this._box);

        const text = this._entry.clutter_text;
        text.connect('text-changed', () => this._refilter());
        text.connect('key-press-event', (_a, event) => this._onKeyPress(event));

        this._grab = Main.pushModal(this._backdrop);
        this._entry.grab_key_focus();

        // A closed or killed window leaves the list; the box stays open.
        for (const item of this._windows)
            this._connect(item.window, 'unmanaged', () => this._forget(item.window));

        const close = () => this.close();
        this._connect(global.workspace_manager, 'active-workspace-changed', close);
        this._connect(Main.overview, 'showing', close);
        this._connect(Main.sessionMode, 'updated', close);
        this._connect(Main.layoutManager, 'monitors-changed', close);

        this._refilter();
        this._place();
        this._box.ease({
            opacity: 255,
            duration: 80,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        });
    }

    // ---- read by the tests
    get closed() {
        return this._closed;
    }

    get mode() {
        return this._mode;
    }

    get items() {
        return this._items;
    }

    get selected() {
        return this._selected;
    }

    get rows() {
        return this._list.get_children();
    }

    get menu() {
        return this._menu;
    }

    get menuButtons() {
        return this._actionButtons ?? [];
    }

    get boxRect() {
        const [x, y] = this._box.get_transformed_position();
        const [w, h] = this._box.get_transformed_size();
        return {x, y, w, h};
    }

    setQuery(text) {
        this._entry.text = text;
    }
    // ----

    _connect(obj, signal, fn) {
        this._signals.push([obj, obj.connect(signal, fn)]);
    }

    _inBox(event) {
        const [x, y] = event.get_coords();
        const r = this.boxRect;
        return x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h;
    }

    // Horizontally centred on its screen, a fifth of the way down. The top
    // stays put while the list grows and shrinks.
    _place() {
        const m = Main.layoutManager.monitors[this.monitorIndex] ?? Main.layoutManager.primaryMonitor;
        const [, w] = this._box.get_preferred_width(-1);
        this._box.set_position(
            Math.round(m.x + (m.width - w) / 2),
            Math.round(m.y + m.height * 0.2));
    }

    _refilter() {
        this._items = rank(this._apps, this._windows, this._entry.text, this._mode);
        this._selected = 0;
        this._offset = 0;
        this._menu = -1;
        this._render();
    }

    // A window went away: drop it, keep the selection on the same row number.
    _forget(window) {
        if (this._closed)
            return;
        this._windows = this._windows.filter(w => w.window !== window);
        const selected = this._selected, offset = this._offset;
        this._items = rank(this._apps, this._windows, this._entry.text, this._mode);
        this._menu = -1;
        const n = this._items.length;
        this._selected = Math.max(0, Math.min(n - 1, selected));
        this._offset = Math.max(0, Math.min(offset, this._selected, n - this._maxRows()));
        this._render();
    }

    _maxRows() {
        return this._settings.get_int('max-rows');
    }

    _move(step) {
        const n = this._items.length;
        if (n === 0)
            return;
        this._menu = -1;
        this._selected = Math.max(0, Math.min(n - 1, this._selected + step));
        const rows = this._maxRows();
        if (this._selected < this._offset)
            this._offset = this._selected;
        else if (this._selected >= this._offset + rows)
            this._offset = this._selected - rows + 1;
        this._render();
    }

    _render() {
        this._actionButtons = [];
        this._list.destroy_all_children();
        if (this._items.length === 0) {
            this._list.add_child(new St.Label({
                style_class: 'quick-launcher-empty',
                text: this._entry.text ? 'No matches' : 'No open windows',
            }));
            return;
        }
        const end = Math.min(this._items.length, this._offset + this._maxRows());
        for (let i = this._offset; i < end; i++)
            this._list.add_child(this._makeRow(this._items[i], i));
    }

    _makeRow(item, index) {
        const row = new St.BoxLayout({
            style_class: 'quick-launcher-row',
            reactive: true,
            track_hover: true,
            x_expand: true,
        });
        if (index === this._selected)
            row.add_style_pseudo_class('selected');
        row.add_child(new St.Bin({
            style_class: 'quick-launcher-icon',
            child: item.app?.create_icon_texture(ICON_SIZE) ??
                new St.Icon({icon_name: 'application-x-executable', icon_size: ICON_SIZE}),
            y_align: Clutter.ActorAlign.CENTER,
        }));
        const name = new St.Label({
            style_class: 'quick-launcher-name',
            text: item.name,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        name.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        row.add_child(name);

        const tag = item.tag;
        if (index === this._selected && this._menu >= 0) {
            row.add_child(this._makeMenu(item));
        } else if (tag) {
            const label = new St.Label({
                style_class: `quick-launcher-tag ${item.kind} ${item.action ?? ''}`,
                text: tag,
                y_align: Clutter.ActorAlign.CENTER,
            });
            label.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            row.add_child(label);
        }
        row.connect('button-release-event', () => {
            this._activate(item);
            return Clutter.EVENT_STOP;
        });
        return row;
    }

    // The buttons that replace the tag of the selected row.
    _makeMenu(item) {
        const box = new St.BoxLayout({
            style_class: 'quick-launcher-actions',
            y_align: Clutter.ActorAlign.CENTER,
        });
        ACTIONS.forEach((action, i) => {
            const content = new St.BoxLayout({style_class: 'quick-launcher-action-content'});
            content.add_child(new St.Icon({icon_name: action.icon, style_class: 'quick-launcher-action-icon'}));
            content.add_child(new St.Label({text: action.label, y_align: Clutter.ActorAlign.CENTER}));
            // Not an St.Button: its release would still reach the row and
            // pick the row. This one keeps the release to itself.
            const button = new St.Bin({
                style_class: `quick-launcher-action ${action.id}`,
                child: content,
                reactive: true,
                track_hover: true,
            });
            if (i === this._menu)
                button.add_style_pseudo_class('selected');
            button.connect('button-release-event', () => {
                this._runAction(item, action.id);
                return Clutter.EVENT_STOP;
            });
            box.add_child(button);
            this._actionButtons.push(button);
        });
        return box;
    }

    _menuMove(step) {
        this._menu = Math.max(0, Math.min(ACTIONS.length - 1, this._menu + step));
        this._render();
    }

    _closeMenu() {
        this._menu = -1;
        this._render();
    }

    _runAction(item, id) {
        if (!item || item.kind !== 'window')
            return;
        const win = item.window;
        if (id === 'here') {
            this._activate({...item, action: 'here'});
            return;
        }
        if (id === 'close') {
            // Same as the window's own close button; the app may still ask
            // to save first. The row goes once the window is gone.
            win.delete(global.get_current_time());
        } else if (id === 'kill') {
            killWindow(win);
        }
        if (this._menu >= 0)
            this._closeMenu();
    }

    _onKeyPress(event) {
        const sym = event.get_key_symbol();
        const state = event.get_state();
        const ctrl = (state & Clutter.ModifierType.CONTROL_MASK) !== 0;
        const shift = (state & Clutter.ModifierType.SHIFT_MASK) !== 0;

        const item = this._items[this._selected];
        if (sym === Clutter.KEY_Escape) {
            if (this._menu >= 0)
                this._closeMenu();
            else
                this.close();
            return Clutter.EVENT_STOP;
        }
        // Before the switcher shortcut: <Super>w would also match Caps+W
        // (Super+Ctrl+Alt+W).
        if (isShortcut(this._settings, 'close-window', event)) {
            this._runAction(item, 'close');
            return Clutter.EVENT_STOP;
        }
        if (this._menu >= 0) {
            if (sym === Clutter.KEY_Right) {
                this._menuMove(1);
                return Clutter.EVENT_STOP;
            }
            if (sym === Clutter.KEY_Left) {
                if (this._menu === 0)
                    this._closeMenu();
                else
                    this._menuMove(-1);
                return Clutter.EVENT_STOP;
            }
            if (sym === Clutter.KEY_Return || sym === Clutter.KEY_KP_Enter || sym === Clutter.KEY_ISO_Enter) {
                this._runAction(item, ACTIONS[this._menu].id);
                return Clutter.EVENT_STOP;
            }
        } else if (sym === Clutter.KEY_Right && item?.kind === 'window' && this._caretAtEnd()) {
            this._menu = 0;
            this._render();
            return Clutter.EVENT_STOP;
        }
        // The shortcut again closes; the other one switches what is listed.
        const own = this._mode === 'windows' ? 'show-windows' : 'show-launcher';
        const other = this._mode === 'windows' ? 'show-launcher' : 'show-windows';
        if (isShortcut(this._settings, own, event)) {
            this.close();
            return Clutter.EVENT_STOP;
        }
        if (isShortcut(this._settings, other, event)) {
            this.setMode(this._mode === 'windows' ? 'all' : 'windows');
            return Clutter.EVENT_STOP;
        }
        const step = {
            [Clutter.KEY_Up]: -1,
            [Clutter.KEY_Down]: 1,
            [Clutter.KEY_ISO_Left_Tab]: -1,
            [Clutter.KEY_Page_Up]: -this._maxRows(),
            [Clutter.KEY_Page_Down]: this._maxRows(),
        }[sym] ?? (sym === Clutter.KEY_Tab ? (shift ? -1 : 1) : 0);
        const ctrlStep = ctrl ? {[Clutter.KEY_p]: -1, [Clutter.KEY_n]: 1, [Clutter.KEY_k]: -1, [Clutter.KEY_j]: 1}[sym] : 0;
        if (step || ctrlStep) {
            this._move(step || ctrlStep);
            return Clutter.EVENT_STOP;
        }
        if (sym === Clutter.KEY_Return || sym === Clutter.KEY_KP_Enter || sym === Clutter.KEY_ISO_Enter) {
            this._activate(this._items[this._selected]);
            return Clutter.EVENT_STOP;
        }
        return Clutter.EVENT_PROPAGATE;
    }

    _caretAtEnd() {
        const text = this._entry.clutter_text;
        const pos = text.get_cursor_position();
        return pos < 0 || pos >= text.text.length;
    }

    setMode(mode) {
        if (mode === this._mode)
            return;
        this._mode = mode;
        if (mode === 'all' && this._apps.length === 0)
            this._apps = collectApps();
        this._entry.hint_text = mode === 'windows' ? 'Switch to window…' : 'Search apps and windows…';
        this._refilter();
    }

    _activate(item) {
        if (!item)
            return;
        this.close();
        this._onActivate(item, this.monitorIndex);
    }

    close() {
        if (this._closed)
            return;
        this._closed = true;
        for (const [obj, id] of this._signals)
            obj.disconnect(id);
        this._signals = [];
        if (this._grab) {
            Main.popModal(this._grab);
            this._grab = null;
        }
        this._backdrop.destroy();
        this._onClosed?.(this);
    }
}

// ---------------------------------------------------------------- extension

export default class QuickLauncherExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._launcher = null;
        this._follow = null;
        for (const [key, mode] of [['show-launcher', 'all'], ['show-windows', 'windows']]) {
            Main.wm.addKeybinding(key, this._settings,
                Meta.KeyBindingFlags.IGNORE_AUTOREPEAT,
                Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW,
                () => this.toggle(mode));
        }
    }

    disable() {
        Main.wm.removeKeybinding('show-launcher');
        Main.wm.removeKeybinding('show-windows');
        this._launcher?.close();
        this._launcher = null;
        this._stopFollowing();
        this._settings = null;
    }

    // Also used by the tests.
    get launcher() {
        return this._launcher;
    }

    toggle(mode) {
        if (this._launcher) {
            this._launcher.close();
            return;
        }
        if (Main.overview.visible)
            Main.overview.hide();
        const focused = global.display.get_focus_window();
        const monitor = focused?.get_monitor() ?? global.display.get_current_monitor();
        this._launcher = new Launcher(this._settings, mode, monitor,
            l => {
                if (this._launcher === l)
                    this._launcher = null;
            },
            (item, mon) => this._activate(item, mon));
    }

    _activate(item, monitor) {
        const time = global.get_current_time();
        if (item.kind === 'window' && item.action === 'here') {
            // Opposite of switching: the window comes to this workspace and
            // the launcher's screen.
            const win = item.window;
            const ws = global.workspace_manager.get_active_workspace();
            if (!win.is_on_all_workspaces() && win.get_workspace() !== ws)
                win.change_workspace(ws);
            if (win.get_monitor() !== monitor && monitor < global.display.get_n_monitors())
                win.move_to_monitor(monitor);
            Main.activateWindow(win, time);
            return;
        }
        if (item.kind === 'window') {
            Main.activateWindow(item.window, time);
            return;
        }
        const app = item.app;
        if (item.action === 'switch') {
            // Most recently used window of the app: its workspace, to the
            // front, focused (on whatever screen it is).
            const win = app.get_windows()[0];
            if (win)
                Main.activateWindow(win, time);
            else
                app.activate_full(-1, time);
            return;
        }
        this._followLaunch(app, monitor);
        if (app.state !== Shell.AppState.STOPPED && app.can_open_new_window())
            app.open_new_window(-1);
        else
            app.activate_full(-1, time);
    }

    // The new window of a started app may open on another screen (GNOME puts
    // it where the mouse is). Move the first one that shows up to the screen
    // the launcher was on.
    _followLaunch(app, monitor) {
        this._stopFollowing();
        if (!this._settings.get_boolean('follow-focus'))
            return;
        const tracker = Shell.WindowTracker.get_default();
        const follow = {app, monitor, windows: []};
        follow.created = global.display.connect('window-created', (_d, win) => {
            const id = win.connect('shown', () => {
                win.disconnect(id);
                follow.windows = follow.windows.filter(w => w[0] !== win);
                if (this._follow !== follow || tracker.get_window_app(win) !== app)
                    return;
                if (win.get_monitor() !== monitor && monitor < global.display.get_n_monitors())
                    win.move_to_monitor(monitor);
                this._stopFollowing();
            });
            follow.windows.push([win, id]);
        });
        follow.timeout = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, FOLLOW_TIMEOUT, () => {
            follow.timeout = 0;
            this._stopFollowing();
            return GLib.SOURCE_REMOVE;
        });
        this._follow = follow;
    }

    _stopFollowing() {
        const f = this._follow;
        if (!f)
            return;
        this._follow = null;
        global.display.disconnect(f.created);
        for (const [win, id] of f.windows)
            win.disconnect(id);
        if (f.timeout)
            GLib.source_remove(f.timeout);
    }
}
