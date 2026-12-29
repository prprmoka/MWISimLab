import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

registerHooks({
    load(url, context, nextLoad) {
        if (url.endsWith(".json") && !context.importAttributes?.type) {
            return {
                format: "json",
                shortCircuit: true,
                source: readFileSync(fileURLToPath(url), "utf8"),
            };
        }
        return nextLoad(url, context);
    },
});

const { ONE_HOUR_NS } = await import("../src/triggerOptimizerCore.js");
const {
    SearchCancelledError,
    buildParamSpecs,
    createEvaluationCache,
    normalizeNativeEvalEntry,
    runTriggerSearch,
    validateNativeMetrics,
} = await import("../src/triggerSearchCore.js");
const {
    buildWasmCacheEnvironmentFingerprint,
    createWasmComboBatchRunner,
    wasmSimResultToNativeEntry,
} = await import("../src/wasmComboSearchEvaluator.js");

function makeBaseRequest() {
    const mkPlayer = (hrid, ab1, ab2) => ({
        input: {
            hrid,
            abilities: [
                { hrid: ab1, level: 80, triggers: [{ dependencyHrid: "/combat_trigger_dependencies/self", conditionHrid: "/combat_trigger_conditions/current_hp", comparatorHrid: "/combat_trigger_comparators/less_than_equal", value: 5001 }] },
                { hrid: ab2, level: 80, triggers: [{ dependencyHrid: "/combat_trigger_dependencies/self", conditionHrid: "/combat_trigger_conditions/current_mp", comparatorHrid: "/combat_trigger_comparators/greater_than_equal", value: 4001 }] },
            ],
        },
        extra: { testServer: false },
    });
    return {
        zoneHrid: "/actions/combat/chimerical_den",
        difficultyTier: 0,
        players: [
            mkPlayer("/players/p1", "/abilities/heal", "/abilities/fountain"),
            mkPlayer("/players/p2", "/abilities/heal", "/abilities/burst"),
        ],
    };
}

function makeCoordinates() {
    return [
        {
            id: "c0",
            playerIndex: 0,
            playerHrid: "/players/p1",
            abilityHrid: "/abilities/heal",
            slots: [0],
            triggerIndex: 0,
            dependencyHrid: "/combat_trigger_dependencies/self",
            conditionHrid: "/combat_trigger_conditions/current_hp",
            comparatorHrid: "/combat_trigger_comparators/less_than_equal",
            originalValue: 5001,
        },
        {
            id: "c1",
            playerIndex: 1,
            playerHrid: "/players/p2",
            abilityHrid: "/abilities/burst",
            slots: [1],
            triggerIndex: 0,
            dependencyHrid: "/combat_trigger_dependencies/self",
            conditionHrid: "/combat_trigger_conditions/current_mp",
            comparatorHrid: "/combat_trigger_comparators/greater_than_equal",
            originalValue: 4001,
        },
    ];
}

function makeSimResult({
    hours = 10,
    isDungeon = false,
    encounters = 120,
    completed = 0,
    failed = 0,
    wipes = 0,
    p1Deaths = 0,
    p2Deaths = 0,
    monsterDeaths = 0,
    p1Dmg = 100000,
    p2Dmg = 200000,
    exp = 3600000,
} = {}) {
    return {
        simulatedTime: hours * ONE_HOUR_NS,
        isDungeon,
        isLabyrinth: false,
        encounters,
        dungeonsCompleted: completed,
        dungeonsFailed: failed,
        lastDungeonFinishTime: isDungeon ? hours * 0.9 * ONE_HOUR_NS : 0,
        lastEncounterFinishTime: hours * 0.95 * ONE_HOUR_NS,
        wipeEvents: Array.from({ length: wipes }, () => ({})),
        deaths: {
            "/players/p1": p1Deaths,
            "/players/p2": p2Deaths,
            "/combat_monsters/goblin": monsterDeaths,
        },
        experienceGained: {
            "/players/p1": { attack: exp / 2 },
            "/players/p2": { magic: exp / 2 },
        },
        attacks: {
            "/players/p1": {
                "/combat_monsters/goblin": {
                    auto_attack: { "100": p1Dmg / 100, miss: 5 },
                },
            },
            "/players/p2": {
                "/combat_monsters/goblin": {
                    burst: { "200": p2Dmg / 200 },
                },
            },
        },
    };
}

class FakeWorker {
    constructor(handler) {
        this.handler = handler;
        this.listeners = new Map();
        this.onmessage = null;
        this.onerror = null;
        this.onmessageerror = null;
        this.terminated = false;
        this.messages = [];
        queueMicrotask(() => {
            if (!this.terminated) this._emit("message", { data: { type: "worker_ready" } });
        });
    }
    addEventListener(type, fn) {
        if (!this.listeners.has(type)) this.listeners.set(type, new Set());
        this.listeners.get(type).add(fn);
    }
    removeEventListener(type, fn) {
        this.listeners.get(type)?.delete(fn);
    }
    _emit(type, ev) {
        for (const fn of this.listeners.get(type) || []) fn(ev);
        if (type === "message" && typeof this.onmessage === "function") this.onmessage(ev);
        if (type === "error" && typeof this.onerror === "function") this.onerror(ev);
    }
    postMessage(msg) {
        if (this.terminated) return;
        this.messages.push(msg);
        if (msg.type === "evaluate") this.handler(this, msg);
    }
    terminate() {
        this.terminated = true;
    }
}

test("wasmSimResultToNativeEntry: planet mode passes validation and computes DPS/deaths", () => {
    const raw = makeSimResult({
        hours: 10,
        isDungeon: false,
        encounters: 100,
        p1Deaths: 2,
        p2Deaths: 0,
        monsterDeaths: 500,
        p1Dmg: 360000,
        p2Dmg: 720000,
    });
    const entry = wasmSimResultToNativeEntry(raw, {
        candidateId: "cand-1",
        seed: 42,
        mode: "planet",
        playerHrids: ["/players/p1", "/players/p2"],
    });
    assert.equal(entry.status, "ok");
    assert.equal(validateNativeMetrics(entry.metrics, "planet").ok, true);
    const norm = normalizeNativeEvalEntry(entry, { mode: "planet" });
    assert.equal(norm.isError, false);
    assert.equal(norm.eph, 10);
    assert.equal(norm.deaths, 2);
    assert.equal(norm.rawMetrics.maxPlayerDeathsHrid, "/players/p1");
    assert.equal(norm.rawMetrics.avgDeathsPerPlayerPerHour, 0.1);
    assert.equal(norm.rawMetrics.maxPlayerDeathsPerHour, 0.2);
    assert.equal(norm.dps, (360000 + 720000) / (10 * 3600));
});

test("wasmSimResultToNativeEntry: dungeon mode uses clears/hour and excludes monster deaths", () => {
    const raw = makeSimResult({
        hours: 12,
        isDungeon: true,
        encounters: 720,
        completed: 14,
        failed: 0,
        wipes: 0,
        p1Deaths: 1,
        p2Deaths: 3,
        monsterDeaths: 2255,
    });
    const entry = wasmSimResultToNativeEntry(raw, {
        candidateId: "dung-1",
        seed: 1007,
        mode: "dungeon",
        playerHrids: ["/players/p1", "/players/p2"],
    });
    assert.equal(validateNativeMetrics(entry.metrics, "dungeon").ok, true);
    const norm = normalizeNativeEvalEntry(entry, { mode: "dungeon" });
    assert.equal(norm.isError, false);
    assert.equal(norm.completed, 14);
    assert.ok(Math.abs(norm.eph - 14 / 12) < 1e-9);
    assert.ok(Math.abs(norm.avgCompletionMinutes - (12 * 60) / 14) < 1e-9);
    assert.equal(norm.deaths, 4);
    assert.equal(norm.rawMetrics.maxPlayerDeathsHrid, "/players/p2");
    assert.ok(Math.abs(norm.rawMetrics.maxPlayerDeathsPerHour - 3 / 12) < 1e-9);
    assert.ok(Math.abs(norm.rawMetrics.avgDeathsPerPlayerPerHour - 4 / 24) < 1e-9);
});

test("wasmSimResultToNativeEntry: empty result becomes error entry", () => {
    const entry = wasmSimResultToNativeEntry(null, { candidateId: "bad", seed: 1, mode: "planet" });
    assert.equal(entry.status, "error");
    assert.equal(normalizeNativeEvalEntry(entry, { mode: "planet" }).isError, true);
});

test("wasmSimResultToNativeEntry: honors mode=dungeon when simResult.isDungeon is omitted, rejects float counts, dedups playerHrids", () => {
    const raw = makeSimResult({
        hours: 10,
        isDungeon: false,
        encounters: 500,
        completed: 10,
        failed: 0,
        wipes: 0,
        p1Dmg: 100000,
        p2Dmg: 200000,
    });
    const entry = wasmSimResultToNativeEntry(raw, {
        candidateId: "dung-omitted",
        seed: 7,
        mode: "dungeon",
        playerHrids: ["/players/p1", "/players/p1", "/players/p2", ""],
    });
    assert.equal(entry.metrics.isDungeon, true);
    assert.equal(entry.metrics.eph, 1);
    assert.equal(entry.metrics.avgCompletionMinutes, 60);
    assert.equal(entry.metrics.totalDamage, 300000);
    assert.equal(entry.metrics.playerCount, 2);

    const floatRaw = makeSimResult({ hours: 10, encounters: 100.4, completed: 2.7 });
    const floatEntry = wasmSimResultToNativeEntry(floatRaw, {
        candidateId: "float-bad",
        seed: 8,
        mode: "dungeon",
        playerHrids: ["/players/p1", "/players/p2"],
    });
    assert.equal(validateNativeMetrics(floatEntry.metrics, "dungeon").ok, false);
    assert.equal(normalizeNativeEvalEntry(floatEntry, { mode: "dungeon" }).isError, true);
});

test("buildWasmCacheEnvironmentFingerprint: isolates gear/food/unselected triggers/coord order and ignores seed/timeLimit", () => {
    const base = makeBaseRequest();
    const coords = makeCoordinates();
    const fpBase = buildWasmCacheEnvironmentFingerprint(base, coords, "planet");

    const withSeedAndTime = { ...base, seed: 999, timeLimit: 12345, visualization: true };
    assert.equal(buildWasmCacheEnvironmentFingerprint(withSeedAndTime, coords, "planet"), fpBase);

    const withGearChange = structuredClone(base);
    withGearChange.players[0].input.equipment = [{ hrid: "/items/staff" }];
    assert.notEqual(buildWasmCacheEnvironmentFingerprint(withGearChange, coords, "planet"), fpBase);

    const withUnselectedTriggerChange = structuredClone(base);
    withUnselectedTriggerChange.players[0].input.abilities[1].triggers[0].value = 9001;
    assert.notEqual(buildWasmCacheEnvironmentFingerprint(withUnselectedTriggerChange, coords, "planet"), fpBase);

    assert.notEqual(buildWasmCacheEnvironmentFingerprint(base, [coords[1], coords[0]], "planet"), fpBase);
    assert.notEqual(buildWasmCacheEnvironmentFingerprint(base, coords, "dungeon"), fpBase);
});

test("createWasmComboBatchRunner: retires worker that crashes between batches without hitting stale handlers", async () => {
    const created = [];
    const runner = createWasmComboBatchRunner({
        reqBase: makeBaseRequest(),
        coordinates: makeCoordinates(),
        playerHrids: ["/players/p1", "/players/p2"],
        mode: "planet",
        threads: 1,
        createWorker: () => {
            const w = new FakeWorker((worker, msg) => {
                queueMicrotask(() => {
                    worker._emit("message", {
                        data: {
                            type: "result",
                            jobId: msg.jobId,
                            result: makeSimResult({ hours: msg.request.timeLimit / ONE_HOUR_NS, encounters: 120 + created.length }),
                        },
                    });
                });
            });
            created.push(w);
            return w;
        },
    });
    const r1 = await runner.evaluateTasks([{ candidateId: "a", seed: 1, hours: 10, vector: [5001, 4001] }]);
    assert.equal(r1[0].encounters, 121);
    assert.equal(created.length, 1);

    // Crash worker while idle between batches
    created[0]._emit("error", { message: "idle crash" });
    assert.equal(created[0].terminated, true);

    const r2 = await runner.evaluateTasks([{ candidateId: "b", seed: 2, hours: 10, vector: [5001, 4001] }]);
    assert.equal(created.length, 2);
    assert.equal(r2[0].encounters, 122);
    runner.dispose();
});

test("createWasmComboBatchRunner: warmup preloads workers, reuses them, and aborts cleanly", async () => {
    const created = [];
    const warmupMsgs = [];
    const runner = createWasmComboBatchRunner({
        reqBase: makeBaseRequest(),
        coordinates: makeCoordinates(),
        playerHrids: ["/players/p1", "/players/p2"],
        mode: "planet",
        threads: 2,
        createWorker: () => {
            const w = new FakeWorker((worker, msg) => {
                queueMicrotask(() => {
                    worker._emit("message", {
                        data: {
                            type: "result",
                            jobId: msg.jobId,
                            result: makeSimResult({ hours: msg.request.timeLimit / ONE_HOUR_NS, encounters: 150 }),
                        },
                    });
                });
            });
            const origPost = w.postMessage.bind(w);
            w.postMessage = (msg) => {
                if (msg.type === "warmup") {
                    warmupMsgs.push(msg);
                    queueMicrotask(() => {
                        if (!w.terminated) w._emit("message", { data: { type: "warmup_done", jobId: msg.jobId } });
                    });
                }
                return origPost(msg);
            };
            created.push(w);
            return w;
        },
    });
    await runner.warmup({ testServer: false });
    assert.equal(created.length, 2);
    assert.equal(warmupMsgs.length, 2);
    assert.ok(warmupMsgs.every((m) => m.testServer === false));

    // Reuse the exact same warmed workers for evaluateTasks
    const res = await runner.evaluateTasks([
        { candidateId: "a", seed: 1, hours: 10, vector: [5001, 4001] },
        { candidateId: "b", seed: 2, hours: 10, vector: [6001, 5001] },
    ]);
    assert.equal(created.length, 2);
    assert.equal(res[0].encounters, 150);
    assert.equal(res[1].encounters, 150);
    runner.dispose();

    // Abort during warmup terminates workers immediately
    const abortCreated = [];
    const abortRunner = createWasmComboBatchRunner({
        reqBase: makeBaseRequest(),
        coordinates: makeCoordinates(),
        playerHrids: ["/players/p1", "/players/p2"],
        mode: "planet",
        threads: 2,
        createWorker: () => {
            const w = new FakeWorker(() => {});
            abortCreated.push(w);
            return w;
        },
    });
    const ac = new AbortController();
    const wp = abortRunner.warmup({ testServer: true, signal: ac.signal });
    ac.abort("cancelled");
    await assert.rejects(() => wp, (err) => err instanceof SearchCancelledError);
    assert.equal(abortCreated.length, 2);
    assert.ok(abortCreated.every((w) => w.terminated));
    abortRunner.dispose();
});

test("createWasmComboBatchRunner: aligns out-of-order responses and records worker errors", async () => {
    const pending = [];
    const runner = createWasmComboBatchRunner({
        reqBase: makeBaseRequest(),
        coordinates: makeCoordinates(),
        playerHrids: ["/players/p1", "/players/p2"],
        mode: "planet",
        threads: 3,
        createWorker: () =>
            new FakeWorker((worker, msg) => {
                pending.push({ worker, msg });
                if (pending.length === 3) {
                    // Resolve in reverse order: index 2 (error), index 1 (ok), index 0 (ok)
                    const [p0, p1, p2] = pending;
                    p2.worker._emit("message", { data: { type: "error", jobId: p2.msg.jobId, message: "boom" } });
                    p1.worker._emit("message", {
                        data: { type: "result", jobId: p1.msg.jobId, result: makeSimResult({ hours: p1.msg.request.timeLimit / ONE_HOUR_NS, encounters: 200 }) },
                    });
                    p0.worker._emit("message", {
                        data: { type: "result", jobId: p0.msg.jobId, result: makeSimResult({ hours: p0.msg.request.timeLimit / ONE_HOUR_NS, encounters: 100 }) },
                    });
                }
            }),
    });

    const results = await runner.evaluateTasks([
        { candidateId: "a", seed: 11, hours: 10, vector: [5001, 4001] },
        { candidateId: "b", seed: 22, hours: 10, vector: [6001, 5001] },
        { candidateId: "c", seed: 33, hours: 10, vector: [7001, 6001] },
    ]);
    assert.equal(results.length, 3);
    assert.equal(results[0].candidateId, "a");
    assert.equal(results[0].seed, 11);
    assert.equal(results[0].encounters, 100);
    assert.equal(results[1].candidateId, "b");
    assert.equal(results[1].seed, 22);
    assert.equal(results[1].encounters, 200);
    assert.equal(results[2].candidateId, "c");
    assert.equal(results[2].seed, 33);
    assert.equal(results[2].isError, true);
    runner.dispose();
});

test("createWasmComboBatchRunner: worker crash fails remaining queued tasks without hanging", async () => {
    const created = [];
    const runner = createWasmComboBatchRunner({
        reqBase: makeBaseRequest(),
        coordinates: makeCoordinates(),
        playerHrids: ["/players/p1", "/players/p2"],
        mode: "planet",
        threads: 1,
        createWorker: () => {
            const w = new FakeWorker((worker) => {
                // Emit both error event and duplicate error to verify no double-counting
                queueMicrotask(() => {
                    worker._emit("error", { message: "worker crashed" });
                    worker._emit("error", { message: "duplicate crash" });
                });
            });
            created.push(w);
            return w;
        },
    });
    const results = await runner.evaluateTasks([
        { candidateId: "t0", seed: 1, hours: 5, vector: [5001, 4001] },
        { candidateId: "t1", seed: 2, hours: 5, vector: [5501, 4501] },
    ]);
    assert.equal(results.length, 2);
    assert.equal(results[0].isError, true);
    assert.equal(results[1].isError, true);
    assert.equal(created[0].terminated, true);
    runner.dispose();
});

test("createWasmComboBatchRunner: abort and dispose immediately terminate workers", async () => {
    const created = [];
    const runner = createWasmComboBatchRunner({
        reqBase: makeBaseRequest(),
        coordinates: makeCoordinates(),
        playerHrids: ["/players/p1", "/players/p2"],
        mode: "planet",
        threads: 2,
        createWorker: () => {
            const w = new FakeWorker(() => {
                // Never reply — wait for abort
            });
            created.push(w);
            return w;
        },
    });
    const ac = new AbortController();
    const promise = runner.evaluateTasks(
        [
            { candidateId: "a", seed: 1, hours: 10, vector: [5001, 4001] },
            { candidateId: "b", seed: 2, hours: 10, vector: [6001, 5001] },
        ],
        { signal: ac.signal }
    );
    ac.abort("budget");
    await assert.rejects(() => promise, (err) => err?.code === "budget_timeout");
    assert.equal(created.length, 2);
    assert.ok(created.every((w) => w.terminated));

    const acCancel = new AbortController();
    const cancelPromise = runner.evaluateTasks(
        [{ candidateId: "c0", seed: 9, hours: 10, vector: [5001, 4001] }],
        { signal: acCancel.signal }
    );
    acCancel.abort("cancelled");
    await assert.rejects(() => cancelPromise, (err) => err instanceof SearchCancelledError);

    runner.dispose();
    await assert.rejects(
        () => runner.evaluateTasks([{ candidateId: "c", seed: 3, hours: 10, vector: [5001, 4001] }]),
        (err) => err instanceof SearchCancelledError
    );
});

test("runTriggerSearch end-to-end with createWasmComboBatchRunner produces hybrid_v3.1 recommendation", async () => {
    const reqBase = makeBaseRequest();
    const coordinates = makeCoordinates();
    const specs = buildParamSpecs(coordinates, reqBase);
    const centerVector = coordinates.map((c) => c.originalValue);

    const runner = createWasmComboBatchRunner({
        reqBase,
        coordinates,
        playerHrids: ["/players/p1", "/players/p2"],
        mode: "planet",
        threads: 2,
        createWorker: () =>
            new FakeWorker((worker, msg) => {
                const hp = msg.request.players[0].input.abilities[0].triggers[0].value;
                const mp = msg.request.players[1].input.abilities[1].triggers[0].value;
                const hours = msg.request.timeLimit / ONE_HOUR_NS;
                // True joint optimum around hp=12001, mp=10001 (+150 encounters/10h vs baseline)
                const gain =
                    (Math.abs(hp - 12001) < 2500 ? 8 : 0) +
                    (Math.abs(mp - 10001) < 2500 ? 8 : 0) -
                    (hp === 5001 && mp === 4001 ? 0 : 0.2);
                const encounters = Math.max(1, Math.round((10 + gain) * hours));
                queueMicrotask(() => {
                    worker._emit("message", {
                        data: {
                            type: "result",
                            jobId: msg.jobId,
                            result: makeSimResult({ hours, encounters }),
                        },
                    });
                });
            }),
    });

    try {
        const result = await runTriggerSearch({
            specs,
            centerVector,
            optimizerSeed: 7,
            budgetMs: 2500,
            mode: "planet",
            config: {
                threads: 2,
                coordinates,
            },
            evaluateTasks: (tasks, opts) => runner.evaluateTasks(tasks, opts),
            cache: createEvaluationCache(),
            cacheKeyBase: {
                server: "live",
                engine: "wasm-browser-combo",
                environmentFingerprint: "test-env",
            },
            displayReplayMs: 0,
            overheadMs: 0,
        });
        assert.equal(result.search.revision, "hybrid_v3.1");
        assert.equal(result.search.actualThreads, 2);
        assert.ok(result.search.evaluations > 0);
        assert.ok(result.baseline.summary !== null);
        assert.ok(Array.isArray(result.recommendation.vector));
        assert.equal(result.recommendation.vector.length, 2);
    } finally {
        runner.dispose();
    }
});
