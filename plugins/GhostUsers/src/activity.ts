// The "Hide activity" switch. For anyone with it on, what they are playing or doing
// (game cards, Active Now, custom status) is taken out of what the app reads.
//
// The app gets this from the presence store. Found by watching the whole client:
//   PresenceStore.getActivities   a list of someone's activities, asked per person
// Two sibling methods are covered too in case other screens use them. Nothing else
// is watched.

import { after } from "@vendetta/patcher";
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

/* ---- the presence store ---- */

const EMPTY: any[] = [];

const looksLikeActivity = (o: any): boolean =>
    !!o && typeof o === "object" && !Array.isArray(o)
    && ("application_id" in o || "applicationId" in o || ("type" in o && "name" in o));

/** Make one presence method answer "nothing" when it is asked about a hidden person.
    [kind] "list": the method returns a list of activities. "one": a single activity. */
function hideFor(patches: (() => void)[], method: string, kind: "list" | "one", required: boolean) {
    const key = `activity.${method}`;
    const target: any = findByStoreName("PresenceStore");
    if (!target || typeof target[method] !== "function") {
        if (required) mark(key, false, `PresenceStore.${method}`);
        return;
    }
    patches.push(
        after(method, target, (args: any[], ret: any) => {
            try {
                if (ret == null || typeof ret !== "object") return ret;
                const ids = targets();
                if (!ids.length) return ret;
                const who = args[0];
                if (typeof who !== "string" || !ids.includes(who)) return ret;
                if (kind === "list") return Array.isArray(ret) && ret.length ? EMPTY : ret;
                return looksLikeActivity(ret) ? null : ret;
            } catch (e) {
                console.log(`[GhostUsers] ${key}`, e);
                return ret;
            }
        }),
    );
    mark(key, true);
}

export function patchActivity(patches: (() => void)[]) {
    targets(); // looked up once up front, so About shows it
    hideFor(patches, "getActivities", "list", true);
    hideFor(patches, "getPrimaryActivity", "one", false);
    hideFor(patches, "getApplicationActivity", "one", false);
}
