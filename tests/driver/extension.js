// SPDX-License-Identifier: GPL-2.0-or-later
//
// Test driver for Quick Launcher. Only ever loaded by tests/run-headless.sh,
// inside a throwaway headless GNOME Shell with two screens. It opens real GTK
// windows, drives the extension with virtual input devices, prints
// "QLTEST PASS/FAIL ..." lines and takes screenshots.

import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import Shell from 'gi://Shell';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

const UUID = GLib.getenv('QL_TEST_UUID');
const OUT = GLib.getenv('QL_TEST_OUT');
const REPO = GLib.getenv('QL_TEST_REPO');

const log = msg => console.log(`QLTEST ${msg}`);
const check = (what, ok, detail = '') => log(`${ok ? 'PASS' : 'FAIL'} ${what}${detail ? ` (${detail})` : ''}`);

const sleep = ms => new Promise(resolve => {
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
        resolve();
        return GLib.SOURCE_REMOVE;
    });
});

function screenshot(name) {
    return new Promise(resolve => {
        const file = Gio.File.new_for_path(`${OUT}/${name}.png`);
        const stream = file.replace(null, false, Gio.FileCreateFlags.NONE, null);
        new Shell.Screenshot().screenshot(false, stream, (shooter, res) => {
            try {
                shooter.screenshot_finish(res);
            } catch (e) {
                log(`screenshot ${name} failed: ${e}`);
            }
            stream.close(null);
            resolve();
        });
    });
}

let keyboard, pointer;
const now = () => GLib.get_monotonic_time();

function key(keyval, modifiers = []) {
    for (const m of modifiers)
        keyboard.notify_keyval(now(), m, Clutter.KeyState.PRESSED);
    keyboard.notify_keyval(now(), keyval, Clutter.KeyState.PRESSED);
    keyboard.notify_keyval(now(), keyval, Clutter.KeyState.RELEASED);
    for (const m of [...modifiers].reverse())
        keyboard.notify_keyval(now(), m, Clutter.KeyState.RELEASED);
}

async function type(text) {
    for (const ch of text)
        key(Clutter.unicode_to_keysym(ch.codePointAt(0)));
    await sleep(250);
}

function click(x, y) {
    pointer.notify_absolute_motion(now(), x, y);
    pointer.notify_button(now(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.PRESSED);
    pointer.notify_button(now(), Clutter.BUTTON_PRIMARY, Clutter.ButtonState.RELEASED);
}

const SUPER = Clutter.KEY_Super_L;
// The default shortcut, which keyd sends for Caps+Alt+Z.
const SHORTCUT = [Clutter.KEY_z, [SUPER, Clutter.KEY_Control_L, Clutter.KEY_Alt_L]];
const ext = () => Main.extensionManager.lookup(UUID);
const launcher = () => ext()?.stateObj?.launcher;
const focusTitle = () => global.display.get_focus_window()?.get_title();
const names = l => l.items.map(i => i.name);

async function open(which = 'space') {
    if (which === 'w')
        key(Clutter.KEY_w, [SUPER]);
    else
        key(...SHORTCUT);
    await sleep(350);
    return launcher();
}

async function press(keyval, modifiers = []) {
    key(keyval, modifiers);
    await sleep(400);
}

const allWindows = () => global.get_window_actors().map(a => a.meta_window);
const findWindows = title => allWindows().filter(w => w.get_title() === title);

async function waitFor(fn, ms = 6000) {
    for (let t = 0; t < ms; t += 100) {
        const v = fn();
        if (v)
            return v;
        await sleep(100);
    }
    return fn();
}

// appId makes GNOME treat the window as that app (icon, name, 'running').
async function openWindow(title, appId = null) {
    const launcherProc = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.NONE});
    launcherProc.setenv('GDK_BACKEND', 'wayland', true);
    if (appId)
        launcherProc.setenv('TESTWIN_APP_ID', appId, true);
    launcherProc.spawnv(['gjs', '-m', `${REPO}/tests/testwin.js`, title]);
    const w = await waitFor(() => findWindows(title)[0]);
    if (!w)
        throw new Error(`window ${title} did not appear`);
    return w;
}

async function run() {
    await sleep(2500);
    const seat = Clutter.get_default_backend().get_default_seat();
    keyboard = seat.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
    pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    Main.overview.hide();
    await sleep(800);

    const mons = Main.layoutManager.monitors;
    check('extension is active', ext()?.state === 1, `state ${ext()?.state} ${ext()?.error ?? ''}`);
    check('test shell has two screens', mons.length === 2, `${mons.length}`);

    // Alpha and Charlie on the big screen, Bravo on the small one (right).
    const wins = {};
    const layout = {Alpha: [80, 80, 900, 700], Charlie: [600, 300, 700, 500], Bravo: [2000, 100, 900, 500]};
    for (const [title, [x, y, w, h]] of Object.entries(layout)) {
        wins[title] = await openWindow(title);
        await sleep(300);
        wins[title].move_resize_frame(false, x, y, w, h);
        await sleep(200);
    }
    // Charlie lives on the second workspace.
    wins.Charlie.change_workspace_by_index(1, false);
    wins.Alpha.activate(global.get_current_time());
    await sleep(200);
    wins.Bravo.activate(global.get_current_time());
    await sleep(400);
    check('setup: Bravo focused on screen 2', focusTitle() === 'Bravo' && wins.Bravo.get_monitor() === 1,
        `${focusTitle()} on ${wins.Bravo.get_monitor()}`);

    // ---- opening and placement
    let l = await open();
    check('shortcut (Caps+Alt+Z) opens the launcher', !!l && !l.closed && Main.modalCount === 1);
    if (!l) {
        log('DONE');
        return;
    }
    check('mode is apps + windows', l.mode === 'all');
    const r = l.boxRect, m1 = mons[1];
    const cx = r.x + r.w / 2;
    check('opens on the focused window\'s screen', cx > m1.x && cx < m1.x + m1.width && r.y >= m1.y,
        `box ${JSON.stringify(r)}`);
    check('centred horizontally, a fifth down', Math.abs(cx - (m1.x + m1.width / 2)) <= 2 &&
        Math.abs(r.y - (m1.y + m1.height * 0.2)) <= 2);
    check('compact width', r.w >= 560 && r.w <= 640, `${r.w}`);
    check('empty query lists apps, at most 8 rows', l.items.length > 0 && l.items.every(i => i.kind === 'app') &&
        l.rows.length <= 8, `${l.items.length} items, ${l.rows.length} rows`);
    await screenshot('01-empty');

    // ---- searching
    await type('quokka');
    check('keyword finds the app', l.items[0]?.name === 'Zebra Testapp', names(l).slice(0, 3).join(', '));
    l.setQuery('');
    await type('zbrtst');
    check('fuzzy letters in order find the app', l.items[0]?.name === 'Zebra Testapp', names(l).slice(0, 3).join(', '));
    l.setQuery('');
    await type('alpha');
    check('window title search', l.items[0]?.kind === 'window' && l.items[0].name === 'Alpha',
        names(l).slice(0, 3).join(', '));
    l.setQuery('');
    await type('xqxqxq');
    check('no match: list is empty and box stays', l.items.length === 0 && l.rows.length === 1 && !l.closed);
    await press(Clutter.KEY_Return);
    check('Enter with no match does nothing', !l.closed);
    l.setQuery('');
    await type('charlie');
    check('window on another workspace is tagged', /Second/.test(l.items[0]?.tag ?? ''), l.items[0]?.tag);
    await screenshot('02-query');

    // ---- keys that close
    await press(Clutter.KEY_Escape);
    check('Esc closes', l.closed && !launcher() && Main.modalCount === 0);
    l = await open();
    await press(...SHORTCUT);
    check('shortcut again closes', l.closed && Main.modalCount === 0);
    l = await open();
    click(10, 10);
    await sleep(300);
    check('click outside closes', l.closed && Main.modalCount === 0);
    l = await open();
    const box = l.boxRect;
    click(box.x + 30, box.y + 20);
    await sleep(300);
    check('click inside the box keeps it open', !l.closed);
    await press(Clutter.KEY_Escape);

    // ---- starting an app: new window lands on the launcher's screen
    pointer.notify_absolute_motion(now(), 300, 300);   // mouse on screen 1
    wins.Bravo.activate(global.get_current_time());
    await sleep(300);
    l = await open();
    await type('quokka');
    await press(Clutter.KEY_Return);
    check('Enter closes the launcher', l.closed && Main.modalCount === 0);
    const launched = await waitFor(() => findWindows('Launched Zebra')[0]);
    check('Enter starts the app', !!launched);
    await sleep(800);
    check('its window is moved to the launcher\'s screen', launched?.get_monitor() === 1,
        `monitor ${launched?.get_monitor()}`);

    // A running app has two rows: 'running' switches, 'new window' opens one.
    wins.Alpha.activate(global.get_current_time());
    await sleep(400);
    l = await open();
    await type('quokka');
    check('running app: "running" row first', l.items[0]?.action === 'switch' && l.items[0].tag === 'running',
        `${l.items[0]?.action} ${l.items[0]?.tag}`);
    check('running app: "new window" row second', l.items[1]?.action === 'new' && l.items[1].tag === 'new window',
        `${l.items[1]?.action} ${l.items[1]?.tag}`);
    await screenshot('03-running');
    await press(Clutter.KEY_Return);
    await sleep(300);
    check('Enter on "running" focuses its window, no new one',
        focusTitle() === 'Launched Zebra' && findWindows('Launched Zebra').length === 1,
        `${focusTitle()}, ${findWindows('Launched Zebra').length} windows`);

    wins.Alpha.activate(global.get_current_time());
    await sleep(400);
    l = await open();
    await type('quokka');
    await press(Clutter.KEY_Down);
    await press(Clutter.KEY_Return);
    const two = await waitFor(() => findWindows('Launched Zebra').length === 2 && 2);
    check('Enter on "new window" opens a new window', two === 2, `${findWindows('Launched Zebra').length}`);
    await sleep(800);
    const newest = findWindows('Launched Zebra').find(w => w !== launched);
    check('the new window is on the launcher\'s screen', newest?.get_monitor() === 0, `monitor ${newest?.get_monitor()}`);

    // 'running' also goes to another workspace.
    newest.change_workspace_by_index(1, false);
    launched.change_workspace_by_index(1, false);
    wins.Alpha.activate(global.get_current_time());
    await sleep(400);
    l = await open();
    await type('quokka');
    await press(Clutter.KEY_Return);
    await sleep(500);
    check('"running" switches to the window\'s workspace and focuses it',
        focusTitle() === 'Launched Zebra' && global.workspace_manager.get_active_workspace_index() === 1,
        `${focusTitle()} on workspace ${global.workspace_manager.get_active_workspace_index()}`);
    newest.change_workspace_by_index(0, false);
    launched.change_workspace_by_index(0, false);
    Main.activateWindow(wins.Alpha, global.get_current_time());
    await sleep(600);

    // ---- window switcher
    wins.Alpha.activate(global.get_current_time());
    await sleep(400);
    l = await open('w');
    check('Super+W opens windows only', l?.mode === 'windows' && l.items.every(i => i.kind === 'window') &&
        l.items.length === 5, names(l ?? {items: []}).join(', '));
    check('focused window is listed last', l.items.at(-1)?.name === 'Alpha',
        `focus ${focusTitle()}, ws ${global.workspace_manager.get_active_workspace_index()}`);
    await screenshot('04-windows');
    const second = l.items[1].name;
    await press(Clutter.KEY_Down);
    check('Down moves the selection', l.selected === 1);
    await press(Clutter.KEY_Return);
    check('Enter switches to the selected window', focusTitle() === second, `${focusTitle()} vs ${second}`);

    l = await open('w');
    await type('charlie');
    await press(Clutter.KEY_Return);
    await sleep(500);
    check('window on another workspace: switches there', focusTitle() === 'Charlie' &&
        global.workspace_manager.get_active_workspace_index() === 1,
        `${focusTitle()} on ${global.workspace_manager.get_active_workspace_index()}`);
    wins.Alpha.activate(global.get_current_time());
    await sleep(600);

    l = await open();
    await press(Clutter.KEY_w, [SUPER]);
    check('Super+W inside the launcher switches to windows', l.mode === 'windows' && !l.closed);
    await press(Clutter.KEY_w, [SUPER]);
    check('Super+W again closes it', l.closed && Main.modalCount === 0);

    // ---- action menu on window rows (Right)
    const CAPS_W = [Clutter.KEY_w, [SUPER, Clutter.KEY_Control_L, Clutter.KEY_Alt_L]];
    for (const t of ['Delta', 'Echo', 'Foxtrot', 'Golf'])
        wins[t] = await openWindow(t);
    wins.Alpha.activate(global.get_current_time());
    await sleep(400);

    l = await open('w');
    await type('delta');
    await press(Clutter.KEY_Right);
    check('Right on a window row opens the menu on Close', l.menu === 0 && l.menuButtons.length === 3,
        `menu ${l.menu}, ${l.menuButtons.length} buttons`);
    await screenshot('05-menu');
    await press(Clutter.KEY_Right);
    check('Right moves to the next button', l.menu === 1 && l.menuButtons[1].has_style_pseudo_class('selected'));
    await press(Clutter.KEY_Right);
    await press(Clutter.KEY_Right);
    check('Right stops at the last button (Kill)', l.menu === 2);
    await press(Clutter.KEY_Left);
    await press(Clutter.KEY_Left);
    await press(Clutter.KEY_Left);
    check('Left on the first button folds the menu', l.menu === -1 && l.menuButtons.length === 0 && !l.closed);
    await press(Clutter.KEY_Right);
    await press(Clutter.KEY_Escape);
    check('Esc folds the menu, launcher stays', l.menu === -1 && !l.closed);
    await press(Clutter.KEY_Right);
    await type('x');
    check('typing folds the menu', l.menu === -1);
    l.setQuery('');
    await type('delta');
    await press(Clutter.KEY_Right);
    await press(Clutter.KEY_Down);
    check('Down folds the menu', l.menu === -1);
    l.setQuery('');
    await type('delta');
    await press(Clutter.KEY_Left);
    await press(Clutter.KEY_Right);
    check('Right with the caret inside the text moves the caret', l.menu === -1);
    await press(Clutter.KEY_Right);
    check('Right with the caret at the end opens the menu', l.menu === 0);

    // Close
    await press(Clutter.KEY_Return);
    const deltaGone = await waitFor(() => findWindows('Delta').length === 0);
    await sleep(300);
    check('Close closes the window, launcher stays open', deltaGone && !l.closed && Main.modalCount === 1);
    check('closed window leaves the list', !names(l).includes('Delta') && l.menu === -1, names(l).join(', '));

    // Caps+W
    l.setQuery('');
    await type('echo');
    await press(...CAPS_W);
    const echoGone = await waitFor(() => findWindows('Echo').length === 0);
    await sleep(300);
    check('Caps+W closes the selected window, launcher stays in windows mode',
        echoGone && !l.closed && l.mode === 'windows');

    // Kill
    l.setQuery('');
    await type('foxtrot');
    await press(Clutter.KEY_Right);
    await press(Clutter.KEY_Right);
    await press(Clutter.KEY_Right);
    await screenshot('06-kill');
    await press(Clutter.KEY_Return);
    const foxGone = await waitFor(() => findWindows('Foxtrot').length === 0);
    await sleep(300);
    check('Kill ends the window\'s process, launcher stays open', foxGone && !l.closed);
    check('Kill leaves other processes alone', findWindows('Alpha').length === 1 && findWindows('Golf').length === 1);

    // Clicking a button
    l.setQuery('');
    await type('golf');
    await press(Clutter.KEY_Right);
    const [bx, by] = l.menuButtons[0].get_transformed_position();
    click(bx + 8, by + 6);
    const golfGone = await waitFor(() => findWindows('Golf').length === 0);
    await sleep(300);
    check('clicking the Close button closes the window', golfGone && !l.closed);

    // App rows get no menu
    await press(Clutter.KEY_Escape);
    l = await open();
    await type('quokka');
    await press(Clutter.KEY_Right);
    check('Right on an app row does nothing', l.items[0]?.kind === 'app' && l.menu === -1 && !l.closed);
    await press(Clutter.KEY_Escape);

    // Bring here: Charlie (workspace 2, screen 1) to workspace 1 and Bravo's
    // screen. Bravo is on every workspace (only the primary screen has
    // workspaces), so focus Alpha first to be on workspace 1.
    Main.activateWindow(wins.Alpha, global.get_current_time());
    await sleep(600);
    wins.Bravo.activate(global.get_current_time());
    await sleep(400);
    l = await open('w');
    await type('charlie');
    await press(Clutter.KEY_Right);
    await press(Clutter.KEY_Right);
    await press(Clutter.KEY_Return);
    await sleep(600);
    check('Bring here moves the window to this workspace and screen and focuses it',
        l.closed && focusTitle() === 'Charlie' && wins.Charlie.located_on_workspace(global.workspace_manager.get_workspace_by_index(0)) &&
        wins.Charlie.get_monitor() === 1 && global.workspace_manager.get_active_workspace_index() === 0,
        `${focusTitle()}, ws ${wins.Charlie.get_workspace()?.index()}, monitor ${wins.Charlie.get_monitor()}, ` +
        `active ${global.workspace_manager.get_active_workspace_index()}`);

    // ... and from workspace 2 to workspace 1 on the same (primary) screen.
    wins.Charlie.move_to_monitor(0);
    await sleep(200);
    wins.Charlie.change_workspace_by_index(1, false);
    Main.activateWindow(wins.Alpha, global.get_current_time());
    await sleep(600);
    l = await open('w');
    await type('charlie');
    await press(Clutter.KEY_Right);
    await press(Clutter.KEY_Right);
    await press(Clutter.KEY_Return);
    await sleep(600);
    check('Bring here on the primary screen changes the workspace, not the view',
        focusTitle() === 'Charlie' && wins.Charlie.get_workspace()?.index() === 0 &&
        wins.Charlie.get_monitor() === 0 && global.workspace_manager.get_active_workspace_index() === 0,
        `${focusTitle()}, ws ${wins.Charlie.get_workspace()?.index()}, monitor ${wins.Charlie.get_monitor()}`);

    // ---- clicking a row
    l = await open('w');
    await type('bravo');
    const row = l.rows[0];
    const [rx, ry] = row.get_transformed_position();
    click(rx + 40, ry + 10);
    await sleep(400);
    check('clicking a row activates it', l.closed && focusTitle() === 'Bravo');

    // ---- disable / enable
    l = await open();
    await Main.extensionManager.disableExtension(UUID);
    await sleep(300);
    check('disable closes the launcher and releases the keyboard', l.closed && Main.modalCount === 0);
    await Main.extensionManager.enableExtension(UUID);
    await sleep(300);
    l = await open();
    check('works again after re-enable', !!l && !l.closed);
    await press(Clutter.KEY_Escape);

    log('DONE');
}

// ---------------------------------------------------------------- README pictures

// Screenshot of the first screen only, into docs/.
function shootScreen(name) {
    const m = Main.layoutManager.monitors[0];
    return new Promise(resolve => {
        const file = Gio.File.new_for_path(`${REPO}/docs/${name}.png`);
        const stream = file.replace(null, false, Gio.FileCreateFlags.NONE, null);
        new Shell.Screenshot().screenshot_area(m.x, m.y, m.width, m.height, stream, (shooter, res) => {
            try {
                shooter.screenshot_area_finish(res);
            } catch (e) {
                log(`FAIL screenshot ${name}: ${e}`);
            }
            stream.close(null);
            resolve();
        });
    });
}

// Real-looking desktop: test windows that pose as installed apps.
async function docs() {
    await sleep(2500);
    const seat = Clutter.get_default_backend().get_default_seat();
    keyboard = seat.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
    pointer = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    Main.overview.hide();
    new Gio.Settings({schema_id: 'org.gnome.desktop.wm.preferences'})
        .set_strv('workspace-names', ['Main', 'Writing']);
    pointer.notify_absolute_motion(now(), 1900, 1070);
    await sleep(800);

    const layout = [
        ['thesis.pdf', 'org.gnome.Papers', [140, 90, 1000, 760], 1],
        ['Downloads', 'org.gnome.Nautilus', [960, 140, 860, 640], 0],
        ['~/Programming', 'org.gnome.Ptyxis', [620, 520, 900, 480], 0],
        ['notes.md', 'org.gnome.TextEditor', [120, 80, 900, 700], 0],
    ];
    for (const [title, appId, [x, y, w, h], ws] of layout) {
        const win = await openWindow(title, appId);
        await sleep(300);
        win.move_resize_frame(false, x, y, w, h);
        await sleep(200);
        // Windows for another workspace are moved without activating them
        // (activating would show an "is ready" notification).
        if (ws)
            win.change_workspace_by_index(ws, false);
        else
            win.activate(global.get_current_time());
        await sleep(300);
    }
    await sleep(500);

    let l = await open();
    await type('text');
    await sleep(300);
    await shootScreen('launcher');
    log(`docs launcher: ${l.items.slice(0, 8).map(i => `${i.name} [${i.tag ?? ''}]`).join(', ')}`);
    await press(Clutter.KEY_Escape);

    l = await open('w');
    await sleep(300);
    await shootScreen('windows');
    log(`docs windows: ${l.items.map(i => `${i.name} [${i.tag ?? ''}]`).join(', ')}`);
    await press(Clutter.KEY_Escape);

    l = await open('w');
    await press(Clutter.KEY_Right);
    await sleep(300);
    await shootScreen('actions');
    log(`docs actions: menu on ${l.items[l.selected]?.name}`);
    await press(Clutter.KEY_Escape);
    await press(Clutter.KEY_Escape);
    log('DONE');
}

export default class QuickLauncherTestDriver extends Extension {
    enable() {
        if (this._started)
            return;
        this._started = true;
        (GLib.getenv('QL_DOCS') ? docs() : run()).catch(e => log(`FAIL driver crashed: ${e}\n${e.stack}`))
            .finally(() => GLib.timeout_add(GLib.PRIORITY_DEFAULT, 300, () => {
                global.context.terminate();
                return GLib.SOURCE_REMOVE;
            }));
    }

    disable() {}
}
