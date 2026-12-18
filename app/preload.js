"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.installGameVolume = installGameVolume;
exports.installStorageWatch = installStorageWatch;
exports.readLocalStorage = readLocalStorage;
exports.restoreLocalStorage = restoreLocalStorage;
exports.readIdb = readIdb;
exports.restoreIdb = restoreIdb;
exports.encodeValue = encodeValue;
exports.decodeValue = decodeValue;
const electron_1 = require("electron");
const API_VERSION = 1;
function subscribe(channel, cb) {
    if (typeof cb !== "function")
        throw new TypeError("callback must be a function");
    const listener = (_e, payload) => {
        try {
            cb(payload);
        }
        catch (err) {
            console.error("[freakClient]", channel, err);
        }
    };
    electron_1.ipcRenderer.on(channel, listener);
    return () => {
        electron_1.ipcRenderer.removeListener(channel, listener);
    };
}
let lastRecovery = null;
function onCrashRecovered(cb) {
    const unsubscribe = subscribe("fc:crashRecovered", cb);
    if (lastRecovery) {
        const payload = lastRecovery;
        queueMicrotask(() => cb(payload));
    }
    return unsubscribe;
}
let windowHidden = false;
function onWindowVisibility(cb) {
    const unsubscribe = subscribe("fc:windowVisibility", cb);
    if (windowHidden)
        queueMicrotask(() => cb(true));
    return unsubscribe;
}
function exposeClient() {
    electron_1.ipcRenderer.on("fc:crashRecovered", (_e, payload) => {
        lastRecovery = payload;
    });
    electron_1.ipcRenderer.on("fc:windowVisibility", (_e, hidden) => {
        windowHidden = hidden === true;
    });
    const info = electron_1.ipcRenderer.sendSync("fc:info");
    const api = {
        apiVersion: API_VERSION,
        clientVersion: info.clientVersion,
        platform: info.platform,
        escapeGesture: true,
        onPtt: (cb) => subscribe("fc:ptt", cb),
        onCrashRecovered,
        onWindowVisibility,
        onSettingsChanged: (cb) => subscribe("fc:settingsChanged", cb),
        setPresence: (presence) => electron_1.ipcRenderer.send("fc:setPresence", presence ?? null),
        getDiagnostics: () => electron_1.ipcRenderer.invoke("fc:getDiagnostics"),
        getSettings: () => electron_1.ipcRenderer.invoke("fc:getSettings"),
        setGraphicsBackend: (backend) => electron_1.ipcRenderer.invoke("fc:setGraphicsBackend", backend),
        relaunch: () => electron_1.ipcRenderer.invoke("fc:relaunch"),
        openSettings: () => electron_1.ipcRenderer.invoke("fc:openSettings"),
        screenShare: true,
        screenAudio: info.screenAudio,
        startScreenAudio: () => electron_1.ipcRenderer.invoke("fc:startScreenAudio"),
        stopScreenAudio: () => electron_1.ipcRenderer.invoke("fc:stopScreenAudio"),
        gameVolume: info.gameVolume,
        setGameVolume: (volume) => electron_1.ipcRenderer.invoke("fc:setGameVolume", volume),
        prepareGameSave: (game, url, data, opts) => electron_1.ipcRenderer.invoke("fc:prepareGameSave", game, url, data ?? null, { wipe: opts?.wipe === true }),
        onGameSave: (cb) => subscribe("fc:gameSave", (p) => cb(p.game, p.data)),
        getAccounts: () => electron_1.ipcRenderer.invoke("fc:accounts:get"),
        addAccountSlot: () => electron_1.ipcRenderer.invoke("fc:accounts:addSlot"),
        updateAccountInfo: (id, patch) => electron_1.ipcRenderer.invoke("fc:accounts:update", id, patch),
        switchAccount: (id) => electron_1.ipcRenderer.invoke("fc:accounts:switch", id),
        removeAccount: (id) => electron_1.ipcRenderer.invoke("fc:accounts:remove", id),
    };
    electron_1.contextBridge.exposeInMainWorld("freakClient", Object.freeze(api));
}
function setupGameFrame() {
    const initial = electron_1.ipcRenderer.sendSync("fc:gameFrame");
    if (typeof initial !== "number")
        return;
    const setVolume = electron_1.contextBridge.executeInMainWorld({ func: installGameVolume, args: [initial] });
    if (typeof setVolume !== "function")
        return;
    electron_1.ipcRenderer.on("fc:gameVolume", (_e, volume) => {
        if (typeof volume === "number")
            setVolume(volume);
    });
}
function installGameVolume(initial, g = globalThis) {
    const clamp = (v) => typeof v === "number" && !Number.isNaN(v) ? Math.min(1, Math.max(0, v)) : null;
    let master = clamp(initial) ?? 1;
    const updaters = new Set();
    const apply = [];
    function patch(proto, name, make) {
        const desc = Object.getOwnPropertyDescriptor(proto, name);
        if (!desc || typeof desc.value !== "function")
            return;
        Object.defineProperty(proto, name, { ...desc, value: make(desc.value) });
    }
    const accessor = (proto, name, kind) => proto && Object.getOwnPropertyDescriptor(proto, name)?.[kind];
    const done = new WeakSet();
    const patchWindow = (g) => {
        const key = g.Object?.prototype;
        if (!key || done.has(key))
            return;
        done.add(key);
        const AudioNodeP = g.AudioNode?.prototype;
        const Ctx = g.AudioContext ?? g.webkitAudioContext;
        const Dest = g.AudioDestinationNode;
        const ParamP = g.AudioParam?.prototype;
        const BaseP = (g.BaseAudioContext ?? Ctx)?.prototype;
        const contextOf = accessor(AudioNodeP, "context", "get");
        const gainOf = accessor(g.GainNode?.prototype, "gain", "get");
        const setValue = accessor(ParamP, "value", "set");
        const currentTime = accessor(BaseP, "currentTime", "get");
        if (AudioNodeP && Ctx && Dest && contextOf && gainOf && setValue && currentTime) {
            const connect = AudioNodeP.connect;
            const cancel = ParamP.cancelScheduledValues;
            const setTarget = ParamP.setTargetAtTime;
            const createGain = BaseP.createGain;
            const gains = new WeakMap();
            const own = new WeakSet();
            const setGain = (gain) => {
                const param = gainOf.call(gain);
                try {
                    const now = currentTime.call(contextOf.call(gain));
                    cancel.call(param, now);
                    setTarget.call(param, master, now, 0.015);
                }
                catch {
                    setValue.call(param, master);
                }
            };
            apply.push((t) => {
                if (own.has(t))
                    setGain(t);
            });
            const gainFor = (target, create) => {
                if (!(target instanceof Dest))
                    return null;
                const ctx = contextOf.call(target);
                if (!(ctx instanceof Ctx))
                    return null;
                let gain = gains.get(ctx);
                if (!gain && create) {
                    gain = createGain.call(ctx);
                    setValue.call(gainOf.call(gain), master);
                    connect.call(gain, target);
                    gains.set(ctx, gain);
                    own.add(gain);
                    updaters.add(new WeakRef(gain));
                }
                return gain ?? null;
            };
            patch(AudioNodeP, "connect", (original) => function connect(target, ...rest) {
                const gain = own.has(this) ? null : gainFor(target, true);
                if (!gain)
                    return original.call(this, target, ...rest);
                original.call(this, gain, ...rest);
                return target;
            });
            patch(AudioNodeP, "disconnect", (original) => function disconnect(...args) {
                const gain = own.has(this) ? null : gainFor(args[0], false);
                if (gain)
                    args[0] = gain;
                return original.apply(this, args);
            });
        }
        const MediaP = g.HTMLMediaElement?.prototype;
        const volume = MediaP && Object.getOwnPropertyDescriptor(MediaP, "volume");
        if (volume?.get && volume.set) {
            const wanted = new WeakMap();
            const viaWebAudio = new WeakSet();
            const setReal = (el) => {
                const w = wanted.get(el) ?? 1;
                volume.set.call(el, viaWebAudio.has(el) ? w : w * master);
            };
            const track = (el) => {
                if (!el || wanted.has(el) || !(el instanceof g.HTMLMediaElement))
                    return;
                wanted.set(el, volume.get.call(el));
                updaters.add(new WeakRef(el));
                setReal(el);
            };
            apply.push((t) => {
                if (wanted.has(t))
                    setReal(t);
            });
            Object.defineProperty(MediaP, "volume", {
                ...volume,
                get() {
                    return wanted.has(this) ? wanted.get(this) : volume.get.call(this);
                },
                set(v) {
                    volume.set.call(this, v);
                    if (!wanted.has(this))
                        updaters.add(new WeakRef(this));
                    wanted.set(this, volume.get.call(this));
                    setReal(this);
                },
            });
            patch(MediaP, "play", (original) => function play(...args) {
                track(this);
                return original.apply(this, args);
            });
            if (Ctx) {
                patch(Ctx.prototype, "createMediaElementSource", (original) => function createMediaElementSource(el) {
                    const node = original.call(this, el);
                    track(el);
                    viaWebAudio.add(el);
                    setReal(el);
                    return node;
                });
            }
            g.addEventListener?.("play", (e) => track(e.target), true);
        }
        const FrameP = g.HTMLIFrameElement?.prototype;
        const frameWindow = accessor(FrameP, "contentWindow", "get");
        if (frameWindow) {
            for (const name of ["contentWindow", "contentDocument"]) {
                const desc = Object.getOwnPropertyDescriptor(FrameP, name);
                if (!desc?.get)
                    continue;
                const get = desc.get;
                Object.defineProperty(FrameP, name, {
                    ...desc,
                    get() {
                        const child = frameWindow.call(this);
                        if (child) {
                            try {
                                patchWindow(child);
                            }
                            catch {
                            }
                        }
                        return get.call(this);
                    },
                });
            }
        }
    };
    patchWindow(g);
    return function setGameVolume(v) {
        const next = clamp(v);
        if (next === null)
            return;
        master = next;
        for (const ref of updaters) {
            const target = ref.deref();
            if (!target) {
                updaters.delete(ref);
                continue;
            }
            for (const fn of apply)
                fn(target);
        }
    };
}
const MAX_SAVE_BYTES = 5 * 1024 * 1024;
const IDB_REREAD_MS = 500;
function setupGameSaveFrame() {
    let job;
    try {
        job = electron_1.ipcRenderer.sendSync("fc:save:attach");
    }
    catch {
        return;
    }
    if (!job)
        return;
    const g = globalThis;
    if (job.wipe) {
        g.stop();
        void wipeThenReload(g, job.part);
        return;
    }
    if (job.part) {
        const part = job.part;
        try {
            restoreLocalStorage(g.localStorage, part.ls);
            if (part.idb?.length) {
                restoreIdb(g.indexedDB, part.idb).catch((err) => restoreFailed(err));
            }
        }
        catch (err) {
            restoreFailed(err);
        }
    }
    watchGameStorage(g);
}
function restoreFailed(err) {
    console.error("[freakClient] сохранение игры не подложилось", err);
    electron_1.ipcRenderer.send("fc:save:part", { restoreFailed: true });
}
async function wipeThenReload(g, part) {
    try {
        g.localStorage.clear();
        const dbs = await g.indexedDB.databases();
        await Promise.all(dbs.map((d) => new Promise((resolve) => {
            if (!d.name)
                return resolve();
            const r = g.indexedDB.deleteDatabase(d.name);
            r.onsuccess = r.onerror = r.onblocked = () => resolve();
        })));
        if (part) {
            restoreLocalStorage(g.localStorage, part.ls);
            if (part.idb?.length)
                await restoreIdb(g.indexedDB, part.idb);
        }
    }
    catch (err) {
        console.error("[freakClient] очистка сохранения игры", err);
    }
    g.location.reload();
}
function watchGameStorage(g) {
    let idb;
    let dirty = false;
    let timer = null;
    let reading = null;
    let lastSent = "";
    const readNow = () => (reading ??= readIdb(g.indexedDB, MAX_SAVE_BYTES)
        .then((r) => {
        idb = r;
    })
        .catch((err) => console.error("[freakClient] чтение IndexedDB игры", err))
        .finally(() => {
        reading = null;
    }));
    let lastReadMs = 0;
    const changed = () => {
        dirty = true;
        if (timer)
            return;
        timer = setTimeout(() => {
            timer = null;
            dirty = false;
            const t0 = Date.now();
            void readNow().then(() => {
                lastReadMs = Date.now() - t0;
                if (dirty)
                    changed();
            });
        }, Math.max(IDB_REREAD_MS, 4 * lastReadMs));
    };
    try {
        electron_1.contextBridge.executeInMainWorld({ func: installStorageWatch, args: [changed] });
    }
    catch {
        dirty = true;
    }
    const partNow = () => {
        const part = { ls: readLocalStorage(g.localStorage) };
        if (idb !== undefined)
            part.idb = idb;
        return part;
    };
    electron_1.ipcRenderer.on("fc:save:collect", async (_e, req) => {
        if (dirty || idb === undefined || reading) {
            dirty = false;
            if (timer)
                clearTimeout(timer);
            timer = null;
            await readNow();
        }
        const part = partNow();
        const s = JSON.stringify(part);
        electron_1.ipcRenderer.send("fc:save:part", { req, part: s === lastSent ? null : part });
        lastSent = s;
    });
    g.addEventListener("pagehide", () => {
        electron_1.ipcRenderer.send("fc:save:part", { final: true, part: partNow() });
    });
}
function installStorageWatch(notify, g = globalThis) {
    const micro = g.queueMicrotask.bind(g);
    let queued = false;
    const ping = () => {
        if (queued)
            return;
        queued = true;
        micro(() => {
            queued = false;
            try {
                notify();
            }
            catch { }
        });
    };
    const wrap = (proto, names) => {
        for (const name of names) {
            const desc = proto && Object.getOwnPropertyDescriptor(proto, name);
            if (!desc || typeof desc.value !== "function")
                continue;
            const original = desc.value;
            Object.defineProperty(proto, name, {
                ...desc,
                value: function (...args) {
                    ping();
                    return original.apply(this, args);
                },
            });
        }
    };
    wrap(g.IDBObjectStore?.prototype, ["put", "add", "delete", "clear", "createIndex", "deleteIndex"]);
    wrap(g.IDBCursor?.prototype, ["update", "delete"]);
    wrap(g.IDBDatabase?.prototype, ["createObjectStore", "deleteObjectStore"]);
    wrap(g.IDBFactory?.prototype, ["deleteDatabase"]);
}
function readLocalStorage(ls) {
    const out = {};
    for (let i = 0; i < ls.length; i++) {
        const k = ls.key(i);
        if (k !== null)
            out[k] = ls.getItem(k) ?? "";
    }
    return out;
}
function restoreLocalStorage(ls, entries) {
    ls.clear();
    for (const [k, v] of Object.entries(entries))
        ls.setItem(k, v);
}
async function readIdb(idb, budget) {
    const out = [];
    let size = 0;
    for (const info of await idb.databases()) {
        if (!info.name)
            continue;
        const name = info.name;
        const db = await new Promise((resolve) => {
            const r = idb.open(name);
            r.onupgradeneeded = () => r.transaction?.abort();
            r.onsuccess = () => resolve(r.result);
            r.onerror = () => resolve(null);
        });
        if (!db)
            continue;
        db.onversionchange = () => db.close();
        try {
            const names = Array.from(db.objectStoreNames);
            const entry = { name, version: db.version, stores: [] };
            if (names.length) {
                const tx = db.transaction(names, "readonly");
                const reads = names.map((n) => {
                    const os = tx.objectStore(n);
                    const kp = os.keyPath;
                    return {
                        meta: {
                            name: n,
                            keyPath: Array.isArray(kp) ? [...kp] : kp,
                            autoIncrement: os.autoIncrement,
                            indexes: Array.from(os.indexNames).map((ix) => {
                                const index = os.index(ix);
                                const ikp = index.keyPath;
                                return { name: ix, keyPath: Array.isArray(ikp) ? [...ikp] : ikp, unique: index.unique, multiEntry: index.multiEntry };
                            }),
                        },
                        keys: os.getAllKeys(),
                        values: os.getAll(),
                    };
                });
                await new Promise((resolve, reject) => {
                    tx.oncomplete = () => resolve();
                    tx.onerror = tx.onabort = () => reject(tx.error);
                });
                for (const r of reads) {
                    const jobs = [];
                    const keys = r.keys.result;
                    const values = r.values.result;
                    const records = keys.map((k, i) => [encodeValue(k, jobs), encodeValue(values[i], jobs)]);
                    await Promise.all(jobs);
                    size += JSON.stringify(records).length;
                    if (size > budget)
                        return null;
                    entry.stores.push({ ...r.meta, records });
                }
            }
            out.push(entry);
        }
        finally {
            db.close();
        }
    }
    return out;
}
function restoreIdb(idb, dbs) {
    return Promise.all(dbs.map((d) => new Promise((resolve, reject) => {
        idb.deleteDatabase(d.name);
        const req = idb.open(d.name, Math.max(1, Math.floor(d.version) || 1));
        req.onupgradeneeded = () => {
            const db = req.result;
            try {
                for (const s of d.stores) {
                    const os = db.createObjectStore(s.name, {
                        keyPath: s.keyPath === null ? undefined : s.keyPath,
                        autoIncrement: s.autoIncrement,
                    });
                    for (const ix of s.indexes)
                        os.createIndex(ix.name, ix.keyPath, { unique: ix.unique, multiEntry: ix.multiEntry });
                    for (const [k, v] of s.records) {
                        if (s.keyPath === null)
                            os.put(decodeValue(v), decodeValue(k));
                        else
                            os.put(decodeValue(v));
                    }
                }
            }
            catch (err) {
                req.transaction?.abort();
                reject(err);
            }
        };
        req.onsuccess = () => {
            req.result.close();
            resolve();
        };
        req.onerror = () => reject(req.error);
    }))).then(() => undefined);
}
const TYPED_ARRAYS = [
    "Int8Array", "Uint8Array", "Uint8ClampedArray", "Int16Array", "Uint16Array", "Int32Array",
    "Uint32Array", "Float16Array", "Float32Array", "Float64Array", "BigInt64Array", "BigUint64Array",
];
function toB64(bytes) {
    let s = "";
    for (let i = 0; i < bytes.length; i += 0x8000)
        s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(s);
}
function fromB64(b) {
    const s = atob(b);
    const out = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++)
        out[i] = s.charCodeAt(i);
    return out;
}
function encodeValue(v, jobs = [], seen = new Set()) {
    switch (typeof v) {
        case "string":
        case "boolean":
            return v;
        case "number":
            return Number.isFinite(v) && !Object.is(v, -0) ? v : { $t: "n", v: Object.is(v, -0) ? "-0" : String(v) };
        case "bigint":
            return { $t: "bi", v: v.toString() };
        case "undefined":
            return { $t: "u" };
        case "object":
            break;
        default:
            throw new TypeError("не клонируется: " + typeof v);
    }
    if (v === null)
        return null;
    const o = v;
    if (seen.has(o))
        throw new TypeError("цикл в значении");
    if (o instanceof ArrayBuffer)
        return { $t: "ab", b: toB64(new Uint8Array(o)) };
    if (ArrayBuffer.isView(o)) {
        const bytes = new Uint8Array(o.buffer, o.byteOffset, o.byteLength);
        return o instanceof DataView ? { $t: "dv", b: toB64(bytes) } : { $t: "ta", c: o.constructor.name, b: toB64(bytes) };
    }
    if (o instanceof Date) {
        const t = o.getTime();
        return { $t: "d", v: Number.isNaN(t) ? "NaN" : t };
    }
    if (o instanceof RegExp)
        return { $t: "re", s: o.source, f: o.flags };
    if (typeof Blob === "function" && o instanceof Blob) {
        const out = { $t: "blob", type: o.type, b: "" };
        if (typeof File === "function" && o instanceof File) {
            out.name = o.name;
            out.lastModified = o.lastModified;
        }
        jobs.push(o.arrayBuffer().then((buf) => {
            out.b = toB64(new Uint8Array(buf));
        }));
        return out;
    }
    seen.add(o);
    try {
        if (Array.isArray(o))
            return Array.from(o, (x) => encodeValue(x, jobs, seen));
        if (o instanceof Map)
            return { $t: "map", v: [...o].map(([k, x]) => [encodeValue(k, jobs, seen), encodeValue(x, jobs, seen)]) };
        if (o instanceof Set)
            return { $t: "set", v: [...o].map((x) => encodeValue(x, jobs, seen)) };
        if (o instanceof Error)
            return { $t: "err", name: o.name, message: o.message };
        const out = {};
        for (const k of Object.keys(o))
            out[k] = encodeValue(o[k], jobs, seen);
        return Object.prototype.hasOwnProperty.call(out, "$t") ? { $t: "o", v: out } : out;
    }
    finally {
        seen.delete(o);
    }
}
function decodeValue(v) {
    if (v === null || typeof v !== "object")
        return v;
    if (Array.isArray(v))
        return v.map(decodeValue);
    const t = v;
    switch (t.$t) {
        case "u":
            return undefined;
        case "n":
            return Number(t.v);
        case "bi":
            return BigInt(t.v);
        case "d":
            return new Date(t.v === "NaN" ? NaN : t.v);
        case "re":
            return new RegExp(t.s, t.f);
        case "ab":
            return fromB64(t.b).buffer;
        case "dv":
            return new DataView(fromB64(t.b).buffer);
        case "ta": {
            const bytes = fromB64(t.b);
            const C = TYPED_ARRAYS.includes(t.c) ? globalThis[t.c] : null;
            return typeof C === "function" ? new C(bytes.buffer, 0, bytes.byteLength / C.BYTES_PER_ELEMENT) : bytes;
        }
        case "blob": {
            const bytes = fromB64(t.b);
            return typeof t.name === "string" && typeof File === "function"
                ? new File([bytes], t.name, { type: t.type, lastModified: t.lastModified })
                : new Blob([bytes], { type: t.type });
        }
        case "map":
            return new Map(t.v.map(([k, x]) => [decodeValue(k), decodeValue(x)]));
        case "set":
            return new Set(t.v.map(decodeValue));
        case "err": {
            const e = new Error(t.message);
            e.name = t.name;
            return e;
        }
        case "o":
            return decodeObject(t.v);
    }
    return decodeObject(t);
}
function decodeObject(o) {
    const out = {};
    for (const k of Object.keys(o))
        out[k] = decodeValue(o[k]);
    return out;
}
if (typeof window !== "undefined") {
    if (window.top === window)
        exposeClient();
    else {
        setupGameSaveFrame();
        setupGameFrame();
    }
}