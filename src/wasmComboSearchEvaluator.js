// Browser WASM multi-worker evaluator adapter for hybrid_v3 / hybrid_v3.1 party trigger search.
// Lets static deployments (e.g. GitHub Pages) run full multi-skill combination optimization
// without a local /api/v41f/native backend, and never falls back to the JS combat simulator.

import { ONE_HOUR_NS, applyCoordinateValues, computeMetrics } from "./triggerOptimizerCore.js";
import { alignEvaluatorResults, normalizeNativeEvalEntry, SearchCancelledError } from "./triggerSearchCore.js";

function fnv1aHex(str) {
    let h1 = 0x811c9dc5;
    let h2 = 0x01000193;
    for (let i = 0; i < str.length; i++) {
        const ch = str.charCodeAt(i);
        h1 ^= ch;
        h1 = Math.imul(h1, 0x01000193);
        h2 ^= ch + (i & 0xff);
        h2 = Math.imul(h2, 0x85ebca6b);
    }
    return `${(h1 >>> 0).toString(16).padStart(8, "0")}${(h2 >>> 0).toString(16).padStart(8, "0")}`;
}

function stableSerialize(value) {
    if (value === null || typeof value !== "object") return JSON.stringify(value);
    if (Array.isArray(value)) return `[${value.map((v) => stableSerialize(v)).join(",")}]`;
    const keys = Object.keys(value).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${stableSerialize(value[k])}`).join(",")}}`;
}

/**
 * Full environment fingerprint covering gear, stats, buffs, food/drinks, house/shrines,
 * unselected ability triggers, mode, and coordinate ordering — while ignoring per-task
 * seed / timeLimit / visualization fields so repeated runs with identical setups hit cache
 * without ever serving stale scores.
 */
export function buildWasmCacheEnvironmentFingerprint(reqBase, coordinates = [], mode = "planet") {
    const cleanReq = reqBase && typeof reqBase === "object" ? { ...reqBase } : {};
    delete cleanReq.seed;
    delete cleanReq.timeLimit;
    delete cleanReq.visualization;
    const coordSig = (coordinates || []).map((c) => ({
        id: c.id,
        playerIndex: c.playerIndex,
        playerHrid: c.playerHrid,
        abilityHrid: c.abilityHrid,
        slots: Array.isArray(c.slots) ? c.slots.slice() : [],
        triggerIndex: c.triggerIndex,
        dependencyHrid: c.dependencyHrid,
        conditionHrid: c.conditionHrid,
        comparatorHrid: c.comparatorHrid,
    }));
    const serialized = stableSerialize({ mode, req: cleanReq, coords: coordSig });
    return `wasm-${fnv1aHex(serialized)}-${serialized.length}`;
}

function makeAbortError(signal) {
    const reason = signal?.reason;
    if (reason instanceof SearchCancelledError) return reason;
    if (reason instanceof Error && (reason.code === "budget_timeout" || reason.code === "budget_exhausted")) {
        return reason;
    }
    const text = reason !== undefined && reason !== null ? String(reason) : "budget_timeout";
    if (text === "budget_timeout" || text === "budget" || text === "budget_exhausted") {
        const err = new Error(text);
        err.code = "budget_timeout";
        return err;
    }
    return new SearchCancelledError(text);
}

function terminateWorker(worker) {
    if (!worker) return;
    try {
        worker.onmessage = null;
        worker.onerror = null;
        worker.onmessageerror = null;
        worker.terminate();
    } catch {
        // ignore termination errors
    }
}

/**
 * Convert a raw Rust WASM simulation result into the exact Native metrics envelope
 * expected by normalizeNativeEvalEntry / validateNativeMetrics.
 */
export function wasmSimResultToNativeEntry(simResult, { candidateId, seed, mode = "planet", playerHrids = [] } = {}) {
    if (!simResult || typeof simResult !== "object") {
        return {
            candidateId: String(candidateId || ""),
            seed,
            status: "error",
            error: { code: "invalid_result", message: "WASM returned empty result" },
        };
    }
    const dedupPlayers = Array.isArray(playerHrids)
        ? Array.from(new Set(playerHrids.filter(Boolean)))
        : [];
    const m = computeMetrics(simResult, dedupPlayers);
    const simNs = Number(simResult.simulatedTime) || 0;
    const hours = simNs / ONE_HOUR_NS;
    const seconds = simNs / 1e9;
    const isDungeon = mode === "dungeon" || m.isDungeon === true;
    const players = dedupPlayers.length > 0 ? dedupPlayers : Object.keys(m.deathsByPlayer || {});
    const playerCount = Math.max(1, players.length || m.playerCount || 1);

    const damageByPlayer = {};
    let totalDamage = 0;
    for (const hrid of players) {
        let dmg = 0;
        const targets = simResult?.attacks?.[hrid] ?? {};
        for (const abilities of Object.values(targets)) {
            for (const casts of Object.values(abilities ?? {})) {
                for (const [bucket, count] of Object.entries(casts ?? {})) {
                    if (bucket === "miss") continue;
                    const numeric = Number(bucket);
                    if (Number.isFinite(numeric)) dmg += numeric * (Number(count) || 0);
                }
            }
        }
        damageByPlayer[hrid] = dmg;
        totalDamage += dmg;
    }

    const expPerHourTotal = m.expPerHour;
    // Pass raw numeric counts without rounding so validateNativeMetrics rejects malformed floats.
    const encounters = Number(simResult.encounters);
    const completed = Number(simResult.dungeonsCompleted ?? 0);
    const failed = Number(simResult.dungeonsFailed ?? 0);
    const wipes = Array.isArray(simResult.wipeEvents) ? simResult.wipeEvents.length : 0;
    const eph = isDungeon
        ? (hours > 0 ? completed / hours : 0)
        : (hours > 0 ? encounters / hours : 0);
    const avgCompletionMinutes = isDungeon && completed > 0 && hours > 0 ? (hours * 60) / completed : null;

    return {
        candidateId: String(candidateId || ""),
        seed: Number(seed) >>> 0,
        status: "ok",
        simulatedTimeNs: simNs,
        metrics: {
            statisticsMode: "full",
            simulatedTimeNs: simNs,
            hours,
            seconds,
            isDungeon,
            isLabyrinth: Boolean(simResult.isLabyrinth),
            encounters,
            dungeonsCompleted: completed,
            dungeonsFailed: failed,
            wipes,
            wipesPer100Hours: hours > 0 ? (wipes * 100) / hours : 0,
            lastDungeonFinishTimeNs: Number(simResult.lastDungeonFinishTime) || 0,
            lastEncounterFinishTimeNs: Number(simResult.lastEncounterFinishTime) || 0,
            eph,
            avgCompletionMinutes,
            teamDps: seconds > 0 ? totalDamage / seconds : 0,
            totalDamage,
            damageByPlayer,
            deaths: m.deathsByPlayer,
            totalDeaths: m.deathsTotal,
            deathsPerHour: m.deathsPerHour,
            avgDeathsPerPlayerPerHour: m.avgDeathsPerPlayerPerHour,
            maxPlayerDeathsPerHour: m.maxPlayerDeathsPerHour,
            maxPlayerDeathsHrid: m.maxPlayerDeathsHrid,
            expPerHourTotal,
            expPerHourPerPlayer: expPerHourTotal / playerCount,
            playerCount,
        },
    };
}

/**
 * Persistent browser Web Worker pool executing Rust WASM evaluations in parallel.
 * Matches runTriggerSearch's evaluateTasks(tasks, { statisticsMode, signal }) contract.
 * On cancel or abort, terminates all workers immediately so no orphan CPU work remains.
 */
export function createWasmComboBatchRunner({
    reqBase,
    coordinates,
    playerHrids = [],
    mode = "planet",
    threads = 4,
    createWorker,
} = {}) {
    if (typeof createWorker !== "function") {
        throw new Error("createWasmComboBatchRunner requires createWorker");
    }
    const maxWorkers = Math.max(1, Math.floor(Number(threads) || 1));
    const workers = [];
    const deadWorkers = new WeakSet();
    const readyMap = new WeakMap();
    let disposed = false;
    let jobSeq = 0;

    const retireWorker = (worker) => {
        if (!worker || deadWorkers.has(worker)) return;
        deadWorkers.add(worker);
        const idx = workers.indexOf(worker);
        if (idx !== -1) workers.splice(idx, 1);
        terminateWorker(worker);
    };

    const setIdleHandlers = (worker) => {
        worker.onmessage = null;
        worker.onmessageerror = null;
        worker.onerror = () => {
            retireWorker(worker);
        };
    };

    const ensureReady = (worker) => {
        if (!readyMap.has(worker)) {
            readyMap.set(
                worker,
                new Promise((resolve, reject) => {
                    const onMsg = ({ data }) => {
                        if (data?.type === "worker_ready") {
                            worker.removeEventListener("message", onMsg);
                            worker.removeEventListener("error", onErr);
                            resolve();
                        }
                    };
                    const onErr = (ev) => {
                        worker.removeEventListener("message", onMsg);
                        worker.removeEventListener("error", onErr);
                        reject(new Error(String(ev?.message || "WASM optimizer worker failed to start")));
                    };
                    worker.addEventListener("message", onMsg);
                    worker.addEventListener("error", onErr);
                })
            );
        }
        return readyMap.get(worker);
    };

    const terminateAll = () => {
        while (workers.length > 0) {
            const w = workers.pop();
            deadWorkers.add(w);
            terminateWorker(w);
        }
    };

    const dispose = () => {
        disposed = true;
        terminateAll();
    };

    const buildTaskRequest = (task) => {
        const valuesById = {};
        coordinates.forEach((coord, idx) => {
            valuesById[coord.id] = Math.round(Number(task.vector[idx]));
        });
        const req = applyCoordinateValues(reqBase, coordinates, valuesById);
        req.seed = Number(task.seed) >>> 0;
        req.timeLimit = Number(task.hours) * ONE_HOUR_NS;
        req.visualization = false;
        return req;
    };

    const ensureWorkers = (count) => {
        const target = Math.max(1, Math.min(maxWorkers, Math.floor(Number(count) || 1)));
        while (workers.length < target) {
            const w = createWorker();
            setIdleHandlers(w);
            ensureReady(w).catch(() => {});
            workers.push(w);
        }
        return workers.slice(0, target);
    };

    /**
     * Preload and compile the Rust WASM engine + game data in every worker before the
     * search pilot runs, so cold network/SHA-256/compile time never poisons msPerSimHour.
     */
    const warmup = async ({ testServer = false, signal = null } = {}) => {
        if (disposed) throw new SearchCancelledError("cancelled");
        if (signal?.aborted) throw makeAbortError(signal);
        const pool = ensureWorkers(maxWorkers);
        return new Promise((resolve, reject) => {
            let settled = false;
            let done = 0;
            const finish = (err) => {
                if (settled) return;
                settled = true;
                if (signal) signal.removeEventListener("abort", onAbort);
                for (const w of pool) {
                    if (!deadWorkers.has(w)) setIdleHandlers(w);
                }
                if (err) reject(err);
                else resolve();
            };
            const onAbort = () => {
                terminateAll();
                finish(makeAbortError(signal));
            };
            if (signal) signal.addEventListener("abort", onAbort, { once: true });

            for (const worker of pool) {
                const jobId = `warmup-${++jobSeq}`;
                let doneOne = false;
                const markOne = (failed = false) => {
                    if (settled || disposed || doneOne) return;
                    doneOne = true;
                    if (failed) retireWorker(worker);
                    done += 1;
                    if (done === pool.length) finish();
                };
                worker.onmessage = ({ data }) => {
                    if (!data || data.jobId !== jobId) return;
                    if (data.type === "warmup_done" || data.type === "error") {
                        markOne(data.type === "error");
                    }
                };
                worker.onerror = () => markOne(true);
                worker.onmessageerror = () => markOne(true);
                ensureReady(worker)
                    .then(() => {
                        if (!settled && !disposed && !deadWorkers.has(worker)) {
                            worker.postMessage({ type: "warmup", jobId, testServer: Boolean(testServer) });
                        } else {
                            markOne(false);
                        }
                    })
                    .catch(() => markOne(true));
            }
        });
    };

    const evaluateTasks = async (tasks, opts = {}) => {
        if (disposed) throw new SearchCancelledError("cancelled");
        const externalSignal = opts.signal || null;
        if (externalSignal?.aborted) {
            throw makeAbortError(externalSignal);
        }
        if (!Array.isArray(tasks) || tasks.length === 0) return [];

        const batchTasks = tasks.map((task, idx) => ({
            candidateId: task.candidateId || `task-${idx}`,
            seed: Number(task.seed) >>> 0,
            hours: Number(task.hours),
            vector: task.vector.map((v) => Math.round(Number(v))),
        }));
        const poolCount = Math.max(1, Math.min(maxWorkers, batchTasks.length));
        ensureWorkers(poolCount);

        const rawResults = new Array(batchTasks.length);
        let nextIdx = 0;
        let doneCount = 0;
        let settled = false;

        return new Promise((resolve, reject) => {
            const onAbort = () => {
                if (settled) return;
                settled = true;
                terminateAll();
                reject(makeAbortError(externalSignal));
            };
            if (externalSignal) externalSignal.addEventListener("abort", onAbort, { once: true });

            const cleanupBatch = () => {
                if (externalSignal) externalSignal.removeEventListener("abort", onAbort);
                for (const w of workers) {
                    if (!deadWorkers.has(w)) setIdleHandlers(w);
                }
            };

            const finishBatch = () => {
                if (settled) return;
                settled = true;
                cleanupBatch();
                try {
                    const aligned = alignEvaluatorResults(batchTasks, rawResults);
                    resolve(aligned.map((entry) => normalizeNativeEvalEntry(entry, { mode })));
                } catch (err) {
                    reject(err);
                }
            };

            const recordAndContinue = (worker, taskIdx, entry, { workerDead = false } = {}) => {
                if (settled || disposed) return;
                if (rawResults[taskIdx] !== undefined) return;
                rawResults[taskIdx] = entry;
                doneCount += 1;
                if (workerDead) retireWorker(worker);
                if (doneCount === batchTasks.length) {
                    finishBatch();
                    return;
                }
                if (workerDead) {
                    const hasLiveWorker = workers.some((w) => !deadWorkers.has(w));
                    if (!hasLiveWorker) {
                        while (nextIdx < batchTasks.length) {
                            const remIdx = nextIdx++;
                            const remTask = batchTasks[remIdx];
                            rawResults[remIdx] = {
                                candidateId: remTask.candidateId,
                                seed: remTask.seed,
                                status: "error",
                                error: {
                                    code: entry?.error?.code || "worker_error",
                                    message: entry?.error?.message || "No live WASM workers remaining",
                                },
                            };
                            doneCount += 1;
                        }
                        finishBatch();
                        return;
                    }
                    return;
                }
                dispatch(worker);
            };

            const dispatch = (worker) => {
                if (settled || disposed || deadWorkers.has(worker) || nextIdx >= batchTasks.length) return;
                const taskIdx = nextIdx++;
                const task = batchTasks[taskIdx];
                const jobId = `wasm-${++jobSeq}`;
                let request;
                try {
                    request = buildTaskRequest(task);
                } catch (err) {
                    recordAndContinue(worker, taskIdx, {
                        candidateId: task.candidateId,
                        seed: task.seed,
                        status: "error",
                        error: { code: "request_error", message: String(err?.message || err) },
                    });
                    return;
                }

                worker.onmessage = ({ data }) => {
                    if (settled || disposed || deadWorkers.has(worker) || !data || data.jobId !== jobId) return;
                    if (data.type === "result") {
                        recordAndContinue(
                            worker,
                            taskIdx,
                            wasmSimResultToNativeEntry(data.result, {
                                candidateId: task.candidateId,
                                seed: task.seed,
                                mode,
                                playerHrids,
                            })
                        );
                    } else if (data.type === "error") {
                        recordAndContinue(worker, taskIdx, {
                            candidateId: task.candidateId,
                            seed: task.seed,
                            status: "error",
                            error: { code: "wasm_error", message: String(data.message || "WASM evaluation failed") },
                        });
                    }
                };
                worker.onerror = (ev) => {
                    if (settled || disposed || deadWorkers.has(worker)) return;
                    recordAndContinue(
                        worker,
                        taskIdx,
                        {
                            candidateId: task.candidateId,
                            seed: task.seed,
                            status: "error",
                            error: { code: "worker_error", message: String(ev?.message || "WASM worker crashed") },
                        },
                        { workerDead: true }
                    );
                };
                worker.onmessageerror = () => {
                    if (settled || disposed || deadWorkers.has(worker)) return;
                    recordAndContinue(worker, taskIdx, {
                        candidateId: task.candidateId,
                        seed: task.seed,
                        status: "error",
                        error: { code: "message_error", message: "Could not read WASM worker response" },
                    });
                };

                ensureReady(worker)
                    .then(() => {
                        if (!settled && !disposed && !deadWorkers.has(worker)) {
                            worker.postMessage({ type: "evaluate", jobId, request, engineMode: "wasm" });
                        }
                    })
                    .catch((err) => {
                        recordAndContinue(
                            worker,
                            taskIdx,
                            {
                                candidateId: task.candidateId,
                                seed: task.seed,
                                status: "error",
                                error: { code: "worker_init_error", message: String(err?.message || err) },
                            },
                            { workerDead: true }
                        );
                    });
            };

            for (const w of workers.slice(0, poolCount)) {
                dispatch(w);
            }
        });
    };

    return {
        warmup,
        evaluateTasks,
        dispose,
        threads: maxWorkers,
    };
}
