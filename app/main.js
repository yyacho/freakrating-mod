"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const electron_1 = require("electron");
const node_path_1 = require("node:path");
const node_fs_1 = require("node:fs");
const config_1 = require("./config");
const gpu_1 = require("./gpu");
const settings_1 = require("./settings");
const navigation_1 = require("./navigation");
const diagnostics_1 = require("./diagnostics");
const profile_1 = require("./profile");
const ptt_1 = require("./ptt");
const discord_1 = require("./discord");
const tray_1 = require("./tray");
const visibility_1 = require("./visibility");
const escape_1 = require("./escape");
const screenShare_1 = require("./screenShare");
const screenAudio_1 = require("./screenAudio");
const gameVolume_1 = require("./gameVolume");
const gameSaveHost_1 = require("./gameSaveHost");

const cli = (0, config_1.parseCli)(process.argv, process.env);
const settings = (0, settings_1.loadSettings)();
const gpu = (0, gpu_1.applyGpuSwitches)(settings, cli.backend);
(0, diagnostics_1.startCrashReporter)();
if (!electron_1.app.requestSingleInstanceLock()) {
    electron_1.app.quit();
    process.exit(0);
}
electron_1.app.userAgentFallback = electron_1.app.userAgentFallback.replace(/\s(Electron|freakrating-client|FreakRating)\/\S+/g, "");
const resumeUrl = process.argv.find((a) => a.startsWith("--resume-url="))?.slice("--resume-url=".length);
const policy = new navigation_1.NavigationPolicy(cli.url);
const startUrl = resumeUrl && policy.isAppUrl(resumeUrl) ? resumeUrl : cli.url;
const ptt = new ptt_1.PushToTalk();
const discord = new discord_1.DiscordPresence();
const screenAudio = new screenAudio_1.ScreenAudio();
let win = null;
let profiling = false;
const PROFILE_LEAD_MS = 5000;
let settingsWin = null;
let quitting = false;
let lastAppUrl = startUrl;
let crashStreak = 0;
let lastCrashAt = 0;
let recovering = false;
let pendingRecovery = null;
let suggestedBackendThisSession = false;
let unresponsiveTimer = null;
const visibility = new visibility_1.WindowVisibility();
const gameSaves = new gameSaveHost_1.GameSaveHost({ window: () => win, dir: (0, node_path_1.join)(electron_1.app.getPath("userData"), "game-saves") });

// ---------- автообновление модов и лаунчера с GitHub ----------
const UPDATE_BASE_URL = "https://raw.githubusercontent.com/yyacho/freakrating-mod/main/";
const LOCAL_VERSION_FILE = (0, node_path_1.join)(electron_1.app.getPath("userData"), "mod-version.json");

function readLocalModVersion() {
    try {
        return JSON.parse(node_fs_1.readFileSync(LOCAL_VERSION_FILE, "utf8")).version || "0.0.0";
    } catch {
        return "0.0.0";
    }
}

function isNewerVersion(remote, local) {
    const r = String(remote).split(".").map((n) => parseInt(n, 10) || 0);
    const l = String(local).split(".").map((n) => parseInt(n, 10) || 0);
    for (let i = 0; i < Math.max(r.length, l.length); i++) {
        if ((r[i] || 0) > (l[i] || 0)) return true;
        if ((r[i] || 0) < (l[i] || 0)) return false;
    }
    return false;
}

async function checkAndApplyUpdates() {
    try {
        const res = await fetch(UPDATE_BASE_URL + "version.json?t=" + Date.now());
        if (!res.ok) return false;
        const manifest = await res.json();
        const localVer = readLocalModVersion();

        if (!manifest || !manifest.version || !isNewerVersion(manifest.version, localVer)) {
            return false;
        }

        const appRoot = (0, node_path_1.dirname)(electron_1.app.getPath("exe"));
        let needRestart = false;

        for (const item of manifest.files || []) {
            if (!item || !item.remote || !item.local) continue;
            const fileRes = await fetch(UPDATE_BASE_URL + item.remote + "?t=" + Date.now());
            if (!fileRes.ok) continue;

            const buf = Buffer.from(await fileRes.arrayBuffer());
            const targetPath = (0, node_path_1.join)(appRoot, item.local);
            const targetDir = (0, node_path_1.dirname)(targetPath);

            if (!node_fs_1.existsSync(targetDir)) {
                node_fs_1.mkdirSync(targetDir, { recursive: true });
            }
            node_fs_1.writeFileSync(targetPath, buf);

            if (item.restart) needRestart = true;
        }

        node_fs_1.writeFileSync(
            LOCAL_VERSION_FILE,
            JSON.stringify({ version: manifest.version, updatedAt: Date.now() }, null, 2),
            "utf8"
        );

        if (needRestart) {
            electron_1.app.relaunch();
            electron_1.app.quit();
            return true;
        }
    } catch (err) {
        console.warn("[updater] Не удалось проверить обновления:", err?.message || err);
    }
    return false;
}

// ---------- мультиаккаунт (изолированные сессии, без лимита) ----------
const accountsFile = (0, node_path_1.join)(electron_1.app.getPath("userData"), "accounts.json");
function loadAccountsState() {
    try {
        const raw = JSON.parse(node_fs_1.readFileSync(accountsFile, "utf8"));
        if (raw && Array.isArray(raw.accounts)) {
            return {
                accounts: raw.accounts,
                activeId: typeof raw.activeId === "string" ? raw.activeId : (raw.accounts[0]?.id || null),
            };
        }
    } catch {}
    return { accounts: [], activeId: null };
}
function saveAccountsState(st) {
    try {
        node_fs_1.writeFileSync(accountsFile, JSON.stringify(st, null, 2), "utf8");
    } catch (err) {
        console.error("[accounts:save]", err);
    }
}
let accountsState = loadAccountsState();
let switchingAccount = false;

function activePartition() {
    const cur = accountsState.accounts.find((a) => a.id === accountsState.activeId);
    return cur ? cur.partition : undefined;
}
function applySessionPermissions(ses) {
    const allowed = new Set([
        "media",
        "pointerLock",
        "fullscreen",
        "keyboardLock",
        "clipboard-sanitized-write",
        "notifications",
        "speaker-selection",
    ]);
    const fromApp = (url) => !!url && policy.isAppUrl(url);
    ses.setPermissionRequestHandler((wc, permission, cb, details) => {
        cb(allowed.has(permission) && fromApp(details.requestingUrl ?? wc.getURL()));
    });
    ses.setPermissionCheckHandler((_wc, permission, origin) => {
        return allowed.has(permission) && fromApp(origin);
    });
}

// ---------- окно мира ----------
function createWindow() {
    const saved = settings.window;
    const w = new electron_1.BrowserWindow({
        width: saved?.width ?? 1280,
        height: saved?.height ?? 800,
        x: saved?.x,
        y: saved?.y,
        minWidth: 800,
        minHeight: 500,
        backgroundColor: "#000000",
        title: "FreakRating",
        icon: (0, node_path_1.join)(__dirname, "../../assets/icon.png"),
        show: false,
        webPreferences: {
            preload: (0, node_path_1.join)(__dirname, "../preload/preload.js"),
            partition: activePartition(),
            contextIsolation: true,
            sandbox: true,
            nodeIntegration: false,
            spellcheck: false,
            backgroundThrottling: false,
            autoplayPolicy: "no-user-gesture-required",
        },
    });
    if (saved?.maximized)
        w.maximize();
    w.once("ready-to-show", () => w.show());
    guardContents(w.webContents);
    w.webContents.on("did-start-navigation", (details) => {
        gameSaves.onNavigation(details.url, details.frame, details.isMainFrame);
    });
    watchCrashes(w);
    watchVisibility(w);
    w.on("close", (e) => {
        saveWindowState(w);
        if (quitting || switchingAccount)
            return;
        if (!(0, navigation_1.isWorldPath)(w.webContents.getURL()))
            return;
        const answer = electron_1.dialog.showMessageBoxSync(w, {
            type: "question",
            buttons: ["Выйти", "Остаться"],
            defaultId: 1,
            cancelId: 1,
            title: "FreakRating",
            message: "Выйти из мира?",
        });
        if (answer !== 0)
            e.preventDefault();
        else
            quitting = true;
    });
    let savesCollected = false;
    w.on("close", (e) => {
        if (e.defaultPrevented || savesCollected || !gameSaves.hasLiveFrames())
            return;
        e.preventDefault();
        savesCollected = true;
        void gameSaves.collectAll(1500).finally(() => {
            if (quitting)
                electron_1.app.quit();
            else
                w.close();
        });
    });
    w.on("closed", () => {
        win = null;
        if (switchingAccount) {
            switchingAccount = false;
            win = createWindow();
        }
    });
    const wc = w.webContents;
    const escape = new escape_1.EscapeGesture({
        grantGesture: () => wc.executeJavaScript("0", true),
        resend: (type, modifiers) => {
            if (!wc.isDestroyed())
                wc.sendInputEvent({ type, keyCode: "Escape", modifiers });
        },
    });
    w.webContents.on("before-input-event", (event, input) => {
        if (policy.isAppUrl(wc.getURL()) && escape.handle(input)) {
            event.preventDefault();
            return;
        }
        if (input.type !== "keyDown")
            return;
        if ((input.control || input.meta) && input.key === ",") {
            event.preventDefault();
            openSettingsWindow();
        }
        if (input.control && input.shift && input.key === "F12") {
            event.preventDefault();
            w.webContents.toggleDevTools();
        }
    });
    void w.loadURL(startUrl);

    // --- Загрузчик модов (.frmod и .js) из корня FreakRating\mod ---
    try {
        const node_zlib_1 = require("node:zlib");
        const modsDir = (0, node_path_1.join)((0, node_path_1.dirname)(electron_1.app.getPath("exe")), "mod");
        if (!node_fs_1.existsSync(modsDir)) {
            node_fs_1.mkdirSync(modsDir, { recursive: true });
        }

        const sanitizeScript = (rawCode) => {
            return String(rawCode || "")
                .replace(/^\uFEFF/, "")
                .replace(/^\/\/\s*==UserScript==[\s\S]*?^\/\/\s*==\/UserScript==\s*/m, "")
                .replace(/^\/\/\s*==UserScript==.*$/gm, "")
                .replace(/^\/\/\s*@.*$/gm, "");
        };

        const extractZipEntries = (buf) => {
            const entries = new Map();
            let eocd = -1;
            for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
                if (buf.readUInt32LE(i) === 0x06054b50) {
                    eocd = i;
                    break;
                }
            }
            if (eocd === -1) return entries;
            const totalEntries = buf.readUInt16LE(eocd + 10);
            let cdOffset = buf.readUInt32LE(eocd + 16);

            for (let idx = 0; idx < totalEntries; idx++) {
                if (cdOffset + 46 > buf.length || buf.readUInt32LE(cdOffset) !== 0x02014b50) break;
                const method = buf.readUInt16LE(cdOffset + 10);
                const compSize = buf.readUInt32LE(cdOffset + 20);
                const nameLen = buf.readUInt16LE(cdOffset + 28);
                const extraLen = buf.readUInt16LE(cdOffset + 30);
                const commentLen = buf.readUInt16LE(cdOffset + 32);
                const localOffset = buf.readUInt32LE(cdOffset + 42);
                const name = buf.subarray(cdOffset + 46, cdOffset + 46 + nameLen).toString("utf8").replace(/^\/+/, "");

                if (localOffset + 30 <= buf.length && buf.readUInt32LE(localOffset) === 0x04034b50) {
                    const lNameLen = buf.readUInt16LE(localOffset + 26);
                    const lExtraLen = buf.readUInt16LE(localOffset + 28);
                    const dataStart = localOffset + 30 + lNameLen + lExtraLen;
                    const raw = buf.subarray(dataStart, dataStart + compSize);
                    try {
                        if (method === 0) {
                            entries.set(name, Buffer.from(raw));
                        } else if (method === 8) {
                            entries.set(name, node_zlib_1.inflateRawSync(raw));
                        }
                    } catch {}
                }
                cdOffset += 46 + nameLen + extraLen + commentLen;
            }
            return entries;
        };

        const findEntryBuffer = (zipMap, entryName) => {
            if (zipMap.has(entryName)) return zipMap.get(entryName);
            for (const [k, v] of zipMap.entries()) {
                if (k.endsWith("/" + entryName) || k === "index.js" || k.endsWith("/index.js")) {
                    return v;
                }
            }
            return null;
        };

        const collectModScripts = () => {
            if (!node_fs_1.existsSync(modsDir)) return [];
            const scripts = [];
            const files = node_fs_1.readdirSync(modsDir).sort();

            for (const file of files) {
                const fullPath = (0, node_path_1.join)(modsDir, file);
                let stat = null;
                try { stat = node_fs_1.statSync(fullPath); } catch {}
                if (!stat || !stat.isFile()) continue;

                const lower = file.toLowerCase();
                if (lower.endsWith(".js")) {
                    try {
                        const code = sanitizeScript(node_fs_1.readFileSync(fullPath, "utf8"));
                        if (code.trim()) scripts.push({ name: file, code });
                    } catch {}
                } else if (lower.endsWith(".frmod") || lower.endsWith(".zip")) {
                    try {
                        const zipMap = extractZipEntries(node_fs_1.readFileSync(fullPath));
                        let entryName = "index.js";
                        const manifestBuf = findEntryBuffer(zipMap, "manifest.json");
                        if (manifestBuf) {
                            try {
                                const manifest = JSON.parse(manifestBuf.toString("utf8"));
                                if (manifest && typeof manifest.entry === "string" && manifest.entry.trim()) {
                                    entryName = manifest.entry.trim().replace(/^\/+/, "");
                                }
                            } catch {}
                        }
                        const entryBuf = findEntryBuffer(zipMap, entryName);
                        if (entryBuf) {
                            const code = sanitizeScript(entryBuf.toString("utf8"));
                            if (code.trim()) scripts.push({ name: `${file}:${entryName}`, code });
                        }
                    } catch (err) {
                        console.error("[frmod:read]", file, err);
                    }
                }
            }
            return scripts;
        };

        const injectIntoFrame = (target, mod) => {
            if (!target || typeof target.executeJavaScript !== "function") return;
            const safeName = JSON.stringify(mod.name);
            const wrapped = `(function() { try { console.info('[frmod] загружен:', ${safeName});\n${mod.code}\n } catch (err) { console.error('[frmod]', ${safeName}, err); } })();`;
            void target.executeJavaScript(wrapped, true).catch((err) => console.error("[frmod:exec]", mod.name, err));
        };

        const loadAllMods = () => {
            const scripts = collectModScripts();
            if (!scripts.length || w.isDestroyed()) return;
            for (const mod of scripts) {
                injectIntoFrame(w.webContents, mod);
                for (const frame of w.webContents.mainFrame.framesInSubtree) {
                    injectIntoFrame(frame, mod);
                }
            }
        };

        w.webContents.on("did-finish-load", () => {
            setTimeout(loadAllMods, 400);
        });
        w.webContents.on("did-frame-finish-load", (_e, isMainFrame, _frameProcessId, frameRoutingId) => {
            if (isMainFrame || w.isDestroyed()) return;
            const targetFrame = w.webContents.mainFrame.framesInSubtree.find((f) => f.routingId === frameRoutingId);
            if (!targetFrame) return;
            const scripts = collectModScripts();
            for (const mod of scripts) injectIntoFrame(targetFrame, mod);
        });
    } catch (err) {
        console.error("[frmod:init]", err);
    }

    if (cli.devtools)
        w.webContents.openDevTools({ mode: "detach" });
    return w;
}

function watchVisibility(w) {
    const push = () => {
        if (w.isDestroyed())
            return;
        const hidden = visibility.update(w);
        if (hidden !== null)
            w.webContents.send("fc:windowVisibility", hidden);
    };
    w.on("minimize", push);
    w.on("restore", push);
    w.on("hide", push);
    w.on("show", push);
    w.webContents.on("did-finish-load", () => {
        if (visibility.current)
            w.webContents.send("fc:windowVisibility", true);
    });
}
function saveWindowState(w) {
    if (w.isDestroyed() || w.isMinimized() || w.isFullScreen())
        return;
    const maximized = w.isMaximized();
    const b = maximized ? (settings.window ?? w.getNormalBounds()) : w.getBounds();
    (0, settings_1.updateSettings)({ window: { x: b.x, y: b.y, width: b.width, height: b.height, maximized } });
}
function guardContents(wc) {
    const onNavigate = (e, url, isMainFrame = true) => {
        if (!isMainFrame)
            return;
        const verdict = policy.decide(url);
        if (verdict === "allow")
            return;
        e.preventDefault();
        if (verdict === "external")
            void electron_1.shell.openExternal(url);
    };
    wc.on("will-navigate", (e) => onNavigate(e, e.url, e.isMainFrame));
    wc.on("will-redirect", (e) => onNavigate(e, e.url, e.isMainFrame));
    wc.setWindowOpenHandler(({ url }) => {
        const u = (0, navigation_1.safeUrl)(url);
        if (u && (0, navigation_1.isExternalScheme)(u))
            void electron_1.shell.openExternal(url);
        return { action: "deny" };
    });
    wc.on("will-attach-webview", (e) => e.preventDefault());
    const remember = (url) => {
        if (policy.isAppUrl(url))
            lastAppUrl = url;
    };
    wc.on("did-navigate", (_e, url) => {
        remember(url);
        screenAudio.stop();
    });
    wc.on("did-navigate-in-page", (_e, url, isMainFrame) => isMainFrame && remember(url));
    wc.on("did-finish-load", () => {
        if (pendingRecovery) {
            wc.send("fc:crashRecovered", pendingRecovery);
            pendingRecovery = null;
        }
    });
}
function setupPermissions() {
    applySessionPermissions(electron_1.session.defaultSession);
    for (const acc of accountsState.accounts) {
        if (acc.partition) {
            applySessionPermissions(electron_1.session.fromPartition(acc.partition));
        }
    }
}
function watchCrashes(w) {
    const wc = w.webContents;
    wc.on("render-process-gone", (_e, d) => {
        if (d.reason === "clean-exit")
            return;
        recover({ kind: "renderer", reason: d.reason, exitCode: d.exitCode });
    });
    wc.on("unresponsive", () => {
        if (unresponsiveTimer)
            return;
        unresponsiveTimer = setTimeout(() => {
            unresponsiveTimer = null;
            if (w.isDestroyed())
                return;
            recover({ kind: "unresponsive", reason: `не отвечает ${config_1.UNRESPONSIVE_RELOAD_MS / 1000} с` }, true);
        }, config_1.UNRESPONSIVE_RELOAD_MS);
    });
    wc.on("responsive", () => {
        if (unresponsiveTimer)
            clearTimeout(unresponsiveTimer);
        unresponsiveTimer = null;
    });
}
electron_1.app.on("child-process-gone", (_e, d) => {
    if (d.type !== "GPU" || d.reason === "clean-exit")
        return;
    recover({ kind: "gpu", reason: d.reason, exitCode: d.exitCode });
});
function recover(ev, killRenderer = false) {
    if (!win || win.isDestroyed())
        return;
    if (recovering)
        return;
    recovering = true;
    setTimeout(() => (recovering = false), 3_000);
    const now = Date.now();
    crashStreak = now - lastCrashAt > config_1.CRASH_STREAK_RESET_MS ? 1 : crashStreak + 1;
    lastCrashAt = now;
    const crash = (0, diagnostics_1.recordCrash)({ ...ev, url: lastAppUrl });
    pendingRecovery = { ...crash, streak: crashStreak };
    const wc = win.webContents;
    if (killRenderer)
        wc.forcefullyCrashRenderer();
    setTimeout(() => {
        if (!win || win.isDestroyed())
            return;
        void win.webContents.loadURL(lastAppUrl);
        if (crashStreak >= config_1.CRASH_STREAK_TO_SUGGEST)
            void suggestOtherBackend();
    }, 1_000);
}
async function suggestOtherBackend() {
    const next = (0, settings_1.nextBackend)(gpu.backend);
    if (suggestedBackendThisSession || !win || !next)
        return;
    suggestedBackendThisSession = true;
    const { response } = await electron_1.dialog.showMessageBox(win, {
        type: "warning",
        buttons: [`Переключить на ${settings_1.BACKEND_LABELS[next]} и перезапустить`, "Оставить как есть"],
        defaultId: 0,
        cancelId: 1,
        title: "FreakRating",
        message: `Мир падает уже ${crashStreak} раза подряд`,
        detail: `Сейчас графика: ${settings_1.BACKEND_LABELS[gpu.backend]}. Часто помогает другой графический режим. ` +
            "Сменить его можно и потом: Ctrl+, или значок в трее → Настройки.",
    });
    if (response === 0) {
        applySettings({ graphicsBackend: next });
        relaunch();
    }
}
function publicSettings() {
    const s = (0, settings_1.loadSettings)();
    return {
        graphicsBackend: s.graphicsBackend,
        activeGraphicsBackend: gpu.backend,
        availableBackends: (0, settings_1.availableBackends)().map((id) => ({ id, label: settings_1.BACKEND_LABELS[id] })),
        restartRequired: s.graphicsBackend !== gpu.backend,
        preferDiscreteGpu: s.preferDiscreteGpu,
        ptt: ptt.status(),
        discord: { enabled: discord.enabled, connected: discord.status().connected },
    };
}
function applySettings(patch) {
    const before = (0, settings_1.loadSettings)();
    const s = (0, settings_1.updateSettings)(patch);
    if ("ptt" in patch)
        ptt.setBinding(s.ptt);
    if (patch.preferDiscreteGpu !== undefined && patch.preferDiscreteGpu !== before.preferDiscreteGpu) {
        (0, gpu_1.preferDiscreteGpuOnWindows)(s.preferDiscreteGpu);
    }
    const pub = publicSettings();
    for (const w of [win, settingsWin]) {
        if (w && !w.isDestroyed())
            w.webContents.send("fc:settingsChanged", pub);
    }
    tray?.refresh();
}
function relaunch() {
    const args = process.argv
        .slice(1)
        .filter((a) => !a.startsWith("--resume-url=") && !a.startsWith("--graphics-backend="));
    args.push(`--resume-url=${lastAppUrl}`);
    quitting = true;
    electron_1.app.relaunch({ args });
    electron_1.app.quit();
}
function openSettingsWindow() {
    if (settingsWin && !settingsWin.isDestroyed()) {
        settingsWin.focus();
        return;
    }
    settingsWin = new electron_1.BrowserWindow({
        width: 520,
        height: 640,
        resizable: true,
        minimizable: false,
        title: "Настройки клиента FreakRating",
        backgroundColor: "#1a0a1f",
        parent: win ?? undefined,
        icon: (0, node_path_1.join)(__dirname, "../../assets/icon.png"),
        webPreferences: {
            preload: (0, node_path_1.join)(__dirname, "../preload/settings-preload.js"),
            contextIsolation: true,
            sandbox: true,
            nodeIntegration: false,
            spellcheck: false,
        },
    });
    settingsWin.setMenu(null);
    settingsWin.webContents.on("will-navigate", (e) => e.preventDefault());
    settingsWin.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    settingsWin.on("closed", () => (settingsWin = null));
    void settingsWin.loadFile((0, node_path_1.join)(__dirname, "../settings/settings.html"));
}
function fromWorld(e) {
    return !!win && e.sender === win.webContents && !!e.senderFrame && policy.isAppUrl(e.senderFrame.url);
}
function fromWin(e) {
    return !!win && e.sender === win.webContents && !!e.senderFrame;
}
function fromGameFrame(e) {
    const frame = e.senderFrame;
    return !!win && e.sender === win.webContents && !!frame && frame.parent !== null && (0, gameVolume_1.isGameOrigin)(frame.origin);
}
function broadcastGameVolume(volume) {
    if (!win || win.isDestroyed())
        return;
    for (const frame of win.webContents.mainFrame.framesInSubtree) {
        if (frame.parent && (0, gameVolume_1.isGameOrigin)(frame.origin))
            frame.send("fc:gameVolume", volume);
    }
}
let gameVolume = settings.gameVolume;
let saveGameVolumeTimer = null;
function saveGameVolume() {
    if (saveGameVolumeTimer)
        clearTimeout(saveGameVolumeTimer);
    saveGameVolumeTimer = setTimeout(() => {
        saveGameVolumeTimer = null;
        (0, settings_1.updateSettings)({ gameVolume });
    }, 500);
}
function flushGameVolume() {
    if (!saveGameVolumeTimer)
        return;
    clearTimeout(saveGameVolumeTimer);
    saveGameVolumeTimer = null;
    (0, settings_1.updateSettings)({ gameVolume });
}
function fromSettings(e) {
    return !!settingsWin && e.sender === settingsWin.webContents;
}
function fromEither(e) {
    return fromWorld(e) || fromSettings(e);
}
async function diagnostics() {
    return (0, diagnostics_1.collectDiagnostics)({
        graphics: { ...publicSettings(), switches: gpu.switches },
        crashStreak,
        discord: discord.status(),
        url: lastAppUrl,
    });
}
function setupIpc() {
    electron_1.ipcMain.on("fc:info", (e) => {
        e.returnValue = {
            clientVersion: electron_1.app.getVersion(),
            platform: process.platform,
            screenAudio: (0, screenShare_1.screenAudioKind)(process.platform),
            gameVolume,
        };
    });
    electron_1.ipcMain.on("fc:gameFrame", (e) => {
        e.returnValue = fromGameFrame(e) ? gameVolume : null;
    });
    electron_1.ipcMain.handle("fc:prepareGameSave", (e, game, url, data, opts) => {
        if (!fromWorld(e))
            return;
        gameSaves.prepare(game, url, data, opts?.wipe === true);
    });
    electron_1.ipcMain.on("fc:save:attach", (e) => {
        e.returnValue = fromWin(e) ? gameSaves.attach(e) : null;
    });
    electron_1.ipcMain.on("fc:save:part", (e, msg) => {
        if (fromWin(e))
            gameSaves.part(e, msg);
    });
    electron_1.ipcMain.handle("fc:setGameVolume", (e, volume) => {
        const next = (0, gameVolume_1.clampVolume)(volume);
        if (!fromWorld(e) || next === null)
            return null;
        gameVolume = next;
        broadcastGameVolume(next);
        saveGameVolume();
        return next;
    });
    electron_1.ipcMain.on("fc:setPresence", (e, presence) => {
        if (fromWorld(e))
            discord.set(presence);
    });
    electron_1.ipcMain.handle("fc:getDiagnostics", (e) => (fromEither(e) ? diagnostics() : null));
    electron_1.ipcMain.handle("fc:getSettings", (e) => (fromEither(e) ? publicSettings() : null));
    electron_1.ipcMain.handle("fc:setGraphicsBackend", (e, backend) => {
        if (!fromEither(e) || !(0, settings_1.isBackend)(backend))
            return null;
        applySettings({ graphicsBackend: backend });
        return publicSettings();
    });
    electron_1.ipcMain.handle("fc:relaunch", (e) => {
        if (fromEither(e))
            relaunch();
    });
    electron_1.ipcMain.handle("fc:openSettings", (e) => {
        if (fromWorld(e))
            openSettingsWindow();
    });
    electron_1.ipcMain.handle("fc:startScreenAudio", (e) => (fromWorld(e) ? screenAudio.start() : null));
    electron_1.ipcMain.handle("fc:stopScreenAudio", (e) => {
        if (fromWorld(e))
            screenAudio.stop();
    });
    electron_1.ipcMain.handle("fc:setPreferDiscreteGpu", (e, on) => {
        if (!fromSettings(e) || typeof on !== "boolean")
            return null;
        applySettings({ preferDiscreteGpu: on });
        return publicSettings();
    });
    electron_1.ipcMain.handle("fc:capturePtt", async (e) => {
        if (!fromSettings(e))
            return null;
        const binding = await ptt.captureNext();
        if (binding)
            applySettings({ ptt: binding });
        return publicSettings();
    });
    electron_1.ipcMain.handle("fc:clearPtt", (e) => {
        if (!fromSettings(e))
            return null;
        applySettings({ ptt: null });
        return publicSettings();
    });
    electron_1.ipcMain.handle("fc:copyDiagnostics", async (e) => {
        if (!fromSettings(e))
            return false;
        electron_1.clipboard.writeText(JSON.stringify(await diagnostics(), null, 2));
        return true;
    });
    electron_1.ipcMain.handle("fc:recordProfile", async (e) => {
        if (!fromSettings(e) || profiling)
            return null;
        profiling = true;
        try {
            if (win && !win.isDestroyed())
                win.focus();
            await new Promise((r) => setTimeout(r, PROFILE_LEAD_MS));
            const dir = await (0, profile_1.recordProfile)(diagnostics);
            electron_1.shell.showItemInFolder((0, node_path_1.join)(dir, "system.json"));
            return dir;
        }
        catch (error) {
            return { error: error.message };
        }
        finally {
            profiling = false;
        }
    });
    electron_1.ipcMain.handle("fc:openDumps", (e) => {
        if (fromSettings(e))
            void electron_1.shell.openPath(electron_1.app.getPath("crashDumps"));
    });
    electron_1.ipcMain.handle("fc:accounts:get", (e) => {
        if (!fromWorld(e))
            return null;
        return accountsState;
    });
    electron_1.ipcMain.handle("fc:accounts:addSlot", (e) => {
        if (!fromWorld(e))
            return null;
        const id = "acc_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 5);
        const partition = "persist:fr_" + id;
        applySessionPermissions(electron_1.session.fromPartition(partition));
        accountsState.accounts.push({ id, partition, label: "", avatar: "", authorized: false });
        accountsState.activeId = id;
        saveAccountsState(accountsState);
        if (win && !win.isDestroyed()) {
            switchingAccount = true;
            win.close();
        }
        return accountsState;
    });
    electron_1.ipcMain.handle("fc:accounts:update", (e, id, patch) => {
        if (!fromWorld(e))
            return null;
        const acc = accountsState.accounts.find((a) => a.id === id);
        if (!acc || !patch || typeof patch !== "object")
            return accountsState;
        if (typeof patch.label === "string" && patch.label.trim())
            acc.label = patch.label.trim().slice(0, 48);
        if (typeof patch.avatar === "string")
            acc.avatar = patch.avatar;
        if (typeof patch.authorized === "boolean")
            acc.authorized = patch.authorized;
        saveAccountsState(accountsState);
        return accountsState;
    });
    electron_1.ipcMain.handle("fc:accounts:switch", (e, id) => {
        if (!fromWorld(e))
            return null;
        if (accountsState.activeId === id)
            return accountsState;
        const acc = accountsState.accounts.find((a) => a.id === id);
        if (!acc)
            return accountsState;
        accountsState.activeId = id;
        saveAccountsState(accountsState);
        if (win && !win.isDestroyed()) {
            switchingAccount = true;
            win.close();
        }
        return accountsState;
    });
    electron_1.ipcMain.handle("fc:accounts:remove", async (e, id) => {
        if (!fromWorld(e))
            return null;
        const target = accountsState.accounts.find((a) => a.id === id);
        if (!target)
            return accountsState;
        try {
            const ses = electron_1.session.fromPartition(target.partition);
            await ses.clearStorageData();
            await ses.clearCache();
        } catch {}
        const wasActive = accountsState.activeId === id;
        accountsState.accounts = accountsState.accounts.filter((a) => a.id !== id);
        if (wasActive) {
            accountsState.activeId = accountsState.accounts[0]?.id || null;
        }
        saveAccountsState(accountsState);
        if (wasActive && win && !win.isDestroyed()) {
            switchingAccount = true;
            win.close();
        }
        return accountsState;
    });
}
let tray = null;
electron_1.app.on("second-instance", () => {
    if (!win)
        return;
    if (win.isMinimized())
        win.restore();
    win.show();
    win.focus();
});
electron_1.app.on("before-quit", () => {
    quitting = true;
});
electron_1.app.on("window-all-closed", () => {
    if (!switchingAccount)
        electron_1.app.quit();
});
electron_1.app.on("will-quit", () => {
    flushGameVolume();
    gameSaves.stop();
    gameSaves.flushAll();
    ptt.stop();
    discord.stop();
    screenAudio.stop();
});
void electron_1.app.whenReady().then(async () => {
    electron_1.Menu.setApplicationMenu(null);
    setupPermissions();
    (0, screenShare_1.setupScreenShare)({ isAppOrigin: (origin) => policy.isAppUrl(origin), parent: () => win });
    setupIpc();
    gameSaves.start();
    if (settings.preferDiscreteGpu)
        (0, gpu_1.preferDiscreteGpuOnWindows)(true);
    ptt.start(settings.ptt);
    ptt.on("down", () => win?.webContents.send("fc:ptt", "down"));
    ptt.on("up", () => win?.webContents.send("fc:ptt", "up"));
    discord.start();

    const restarting = await checkAndApplyUpdates();
    if (restarting) return;

    win = createWindow();
    tray = (0, tray_1.createTray)({
        show: () => {
            win?.show();
            win?.focus();
        },
        reload: () => void win?.webContents.loadURL(lastAppUrl),
        openSettings: openSettingsWindow,
        toggleDevTools: () => win?.webContents.toggleDevTools(),
        openDumps: () => void electron_1.shell.openPath(electron_1.app.getPath("crashDumps")),
        quit: () => {
            quitting = true;
            electron_1.app.quit();
        },
    });
});