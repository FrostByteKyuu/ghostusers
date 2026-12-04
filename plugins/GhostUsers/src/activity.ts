// The "Hide activity" switch. For anyone with it on, what they are playing or doing
// (the game card, Active Now, "playing ..." lines) is taken out of what the app reads.
//
// The store and method that feed the card on this build are not known, so this
// watches the presence / activity / friends stores. Whenever one of them is asked
// about a hidden person, or hands back something that holds them, it is reported in
// About ("actHit...") and, when the method is an activity one, the person's
// activity is removed from the answer. Once the real source is clear this gets
// narrowed down to it.

import { after } from "@vendetta/patcher";
import * as metro from "@vendetta/metro";
import { findByStoreName } from "@vendetta/metro";
import { diag, mark, onHiddenSetChanged, opt, store } from "./core";

/* ---- who is being hidden ---- */

let generation = 0;
onHiddenSetChanged(() => generation++);
let cacheGen = -1;
let cache: string[] = [];

function targets(): string[] {
    if (cacheGen === generation) return cache;
    cache = Object.keys(store.users ?? {}).filter((id: string) => opt(id, "hideActivity"));
    cacheGen = generation;
    diag.patches["actTargets"] = `ok · ${cache.length} person(s) with Hide activity on`;
    return cache;
}

/** Ask the app to redraw after the switch is flipped. Asked twice on purpose. */
export function refreshActivity() {
    generation++;
    const emit = () => {
        for (const name of ["PresenceStore", "UserProfileStore"]) {
            try {
                const s: any = findByStoreName(name);
                s?.emitChange?.();
            } catch (e) {
                console.log("[GhostUsers] refreshActivity", e);
            }
        }
    };
    emit();
    setTimeout(emit, 400);
}

/* ---- helpers ---- */

const shapeOf = (v: any): string =>
    Array.isArray(v)
        ? `array(${v.length})${v.length ? " of " + typeof v[0] : ""}`
        : v && typeof v === "object"
            ? `object(${Object.keys(v).length} keys)`
            : typeof v;

const userIdOf = (e: any): string | undefined =>
    typeof e === "string" ? e : e?.userId ?? e?.user_id ?? e?.user?.id ?? e?.id;

const looksLikeActivity = (o: any): boolean =>
    !!o && typeof o === "object" && !Array.isArray(o)
    && ("application_id" in o || "applicationId" in o || ("type" in o && "name" in o));

function methodNames(obj: any): string[] {
    const names: string[] = [];
    let o = obj;
    for (let i = 0; o && o !== Object.prototype && i < 6; i++) {
        for (const k of Object.getOwnPropertyNames(o)) {
            try {
                if (typeof obj[k] === "function" && !names.includes(k)) names.push(k);
            } catch { /* some getters throw */ }
        }
        o = Object.getPrototypeOf(o);
    }
    return names;
}

function allStores(): { stores: any[]; route: string } {
    try {
        const CS: any = findByStoreName("ChannelStore");
        const getAll = CS?.constructor?.getAll;
        if (typeof getAll === "function") {
            const list = getAll.call(CS.constructor);
            if (Array.isArray(list) && list.length) return { stores: list, route: "getAll" };
        }
    } catch { /* try the next route */ }
    try {
        const findAll = (metro as any).findAll;
        if (typeof findAll === "function") {
            const list = findAll((m: any) => {
                try {
                    return typeof m?.getName === "function" && typeof m?.emitChange === "function";
                } catch {
                    return false;
                }
            });
            if (Array.isArray(list) && list.length) return { stores: list, route: "findAll" };
        }
    } catch { /* try the next route */ }
    const named = ["PresenceStore", "UserProfileStore"].map(n => findByStoreName(n)).filter(Boolean);
    return { stores: named, route: "named only" };
}

/* ---- the watchers ---- */

const STORE_NAME = /presence|activit|nowplaying|friend|relationship|game|stream|spotify|rich/i;
const METHOD_NAME = /^(get|is|has|list|find|use)/;
const ACTIVITYISH = /activit|presence|game|playing|primary|rich|stream|spotify|nowplaying/i;
const SKIP = new Set(["getName", "getDispatchToken"]);

const EMPTY: any[] = [];
const stable: Record<string, any> = {};
let busy = false;

/** One watcher per store method. It has to be its own function: a callback made
    inside a loop was handed the wrong variables on this engine, so everything it
    needs is passed in. */
function watch(patches: (() => void)[], s: any, storeName: string, method: string): boolean {
    const hitKey = `actHit.${storeName}.${method}`;
    const applies = ACTIVITYISH.test(method);
    let calls = 0;
    let hits = 0;

    const report = (why: string, ret: any, hid: boolean) => {
        hits++;
        diag.patches[hitKey] = `ok · HIT · ${why} · calls ${calls} · hits ${hits} · ${shapeOf(ret)}`
            + (hid ? " · hidden from it" : " · seen only");
    };

    try {
        patches.push(
            after(method, s, (args: any[], ret: any) => {
                calls++;
                if (busy || ret == null || typeof ret !== "object") return ret;
                busy = true;
                try {
                    const ids = targets();
                    if (!ids.length) return ret;
                    const argHit = args.some((a: any) => typeof a === "string" && ids.includes(a));

                    if (Array.isArray(ret)) {
                        if (argHit) {
                            // a list of activities, asked about a hidden person
                            if (!ret.length || !looksLikeActivity(ret[0])) return ret;
                            report("asked about them", ret, applies);
                            return applies ? EMPTY : ret;
                        }
                        const kept = ret.filter((e: any) => !ids.includes(userIdOf(e) as string));
                        if (kept.length === ret.length) return ret;
                        report("list holds them", ret, applies);
                        if (!applies) return ret;
                        const last = stable[hitKey];
                        if (last && last.length === kept.length && last.every((x: any, i: number) => x === kept[i])) return last;
                        stable[hitKey] = kept;
                        return kept;
                    }

                    if (argHit && looksLikeActivity(ret)) {
                        report("asked about them", ret, applies);
                        return applies ? null : ret;
                    }

                    const proto = Object.getPrototypeOf(ret);
                    if ((proto === Object.prototype || proto === null) && ids.some((id: string) => id in ret)) {
                        report("object keyed by them", ret, applies);
                        if (!applies) return ret;
                        const size = Object.keys(ret).length;
                        const last = stable[hitKey];
                        if (last && last.from === ret && last.gen === generation && last.size === size) return last.copy;
                        const copy: any = {};
                        for (const k of Object.keys(ret)) if (!ids.includes(k)) copy[k] = ret[k];
                        stable[hitKey] = { from: ret, gen: generation, size, copy };
                        return copy;
                    }
                    return ret;
                } catch (e) {
                    console.log(`[GhostUsers] ${hitKey}`, e);
                    return ret;
                } finally {
                    busy = false;
                }
            }),
        );
        return true;
    } catch {
        return false; // this one cannot be patched; carry on
    }
}

export function patchActivity(patches: (() => void)[]) {
    targets(); // looked up once up front, so About shows it

    const { stores, route } = allStores();
    const patched: string[] = [];
    let methods = 0;

    for (const s of stores) {
        let storeName = "";
        try {
            storeName = String(s.getName());
        } catch {
            continue;
        }
        if (!STORE_NAME.test(storeName)) continue;

        let any = false;
        for (const method of methodNames(s)) {
            if (!METHOD_NAME.test(method) || SKIP.has(method)) continue;
            if (watch(patches, s, storeName, method)) {
                methods++;
                any = true;
            }
        }
        if (any) patched.push(storeName);
    }

    diag.patches["actScan"] = `ok · route ${route} · ${methods} methods on ${patched.length} stores: ${patched.join(", ")}`;
    mark("activity", methods > 0, "could not watch any store");
}
