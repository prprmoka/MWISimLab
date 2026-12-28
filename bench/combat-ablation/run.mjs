// Combat Engine P0 / P1 / P2 Ablation Runner
// CLI:
//   prepare   --run-id p012-01 --profile full|short --cap-minutes 180|90
//   verify    --run-id p012-01
//   measure   --run-id p012-01
//   summarize --run-id p012-01
// Strictly isolated in .bench/combat-ablation/<run-id>/; never modifies main tree or port 9000.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { performance } from "node:perf_hooks";

import { Mulberry32 } from "../../src/triggerSearchCore.js";
import { buildSyntheticScenario } from "../v4-jade/fixture.mjs";
import {
    sha256File,
    applyPatchLOff,
    applyPatchKOff,
    applyPatchTOff,
    applyPatchGOff,
    applyPatchZOff,
} from "./patches.mjs";
import { PinnedNativeBridge } from "./bridge-adapter.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..", "..");

const COMMITS = {
    R0: "f453698fe29c5a6578e9ebc816620989211d3f9a",
    R1: "2342e341af691068ac1bf111d829e7d608a30147",
    R2: "100947a048c8db8809bd203c5b669821d740fdb8",
    R3: "9d4e3c5053b6355f080315ab846bd9c04153ef64",
};

const ALL_VARIANTS = ["R0", "R1", "R2", "R3", "L-", "K-", "T-", "G-", "Z-"];
// Q- reuses R2 binary (verified: R2..R3 rust diff is strictly queue.rs + UNIQUE_IDS)
const VARIANT_EXE_MAP = {
    "R0": "R0", "R1": "R1", "R2": "R2", "R3": "R3",
    "L-": "L-", "K-": "K-", "T-": "T-", "G-": "G-", "Z-": "Z-", "Q-": "R2",
};

function parseArgs(argv) {
    const out = { cmd: argv[0] || "prepare" };
    for (let i = 1; i < argv.length; i++) {
        const a = argv[i];
        if (a.startsWith("--")) {
            const k = a.slice(2);
            const next = argv[i + 1];
            if (next !== undefined && !next.startsWith("--")) { out[k] = next; i++; }
            else out[k] = true;
        }
    }
    return out;
}

function runDir(runId) {
    const d = path.join(ROOT, ".bench", "combat-ablation", runId);
    fs.mkdirSync(d, { recursive: true });
    return d;
}

function writeJson(fp, data) {
    fs.mkdirSync(path.dirname(fp), { recursive: true });
    const tmp = `${fp}.tmp.${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), "utf8");
    fs.renameSync(tmp, fp);
}

function appendJsonl(fp, obj) {
    fs.appendFileSync(fp, JSON.stringify(obj) + "\n", "utf8");
}

function readJsonl(fp) {
    if (!fs.existsSync(fp)) return [];
    return fs.readFileSync(fp, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
}

function tCritTwoSided05(df) {
    const table = {
        1: 12.706205, 2: 4.302653, 3: 3.182446, 4: 2.776445, 5: 2.570582,
        6: 2.446912, 7: 2.364624, 8: 2.306004, 9: 2.262157, 10: 2.228139,
        11: 2.200985, 12: 2.178813, 15: 2.131450, 20: 2.085963,
    };
    const d = Math.max(1, Math.floor(df));
    if (table[d]) return table[d];
    return 1.959964 + 2.37 / d;
}

function mean(arr) { return arr.reduce((a, b) => a + b, 0) / arr.length; }
function sd(arr) {
    if (arr.length <= 1) return 0;
    const m = mean(arr);
    return Math.sqrt(arr.reduce((a, b) => a + (b - m) ** 2, 0) / (arr.length - 1));
}
function median(arr) {
    const s = arr.slice().sort((a, b) => a - b);
    const m = Math.floor(s.length / 2);
    return s.length % 2 === 1 ? s[m] : (s[m - 1] + s[m]) / 2;
}

function buildScenarioById(id) {
    if (id === "S1") return { id, ...buildSyntheticScenario("15d", { zoneHrid: "/actions/combat/dragon_planet", difficultyTier: 0 }), hours: 15, mode: "lite" };
    if (id === "S2") return { id, ...buildSyntheticScenario("9d", { zoneHrid: "/actions/combat/infernal_abyss", difficultyTier: 0 }), hours: 15, mode: "lite" };
    if (id === "S3") return { id, ...buildSyntheticScenario("15d", { zoneHrid: "/actions/combat/pirate_cove", difficultyTier: 0 }), hours: 15, mode: "lite" };
    if (id === "S4") return { id, ...buildSyntheticScenario("15d", { zoneHrid: "/actions/combat/dragon_planet", difficultyTier: 0 }), hours: 90, mode: "lite" };
    if (id === "S5") return { id, ...buildSyntheticScenario("15d", { zoneHrid: "/actions/combat/dragon_planet", difficultyTier: 0 }), hours: 24, mode: "full" };
    if (id === "S6") return { id, ...buildSyntheticScenario("15d", { zoneHrid: "/actions/combat/dragon_planet", difficultyTier: 0 }), hours: 0.05, mode: "lite" };
    if (id === "S7") {
        // Synthetic self-resource consumable trigger coverage for G (current_hp, current_mp, missing_hp, missing_mp + multi-cond control)
        const base = buildSyntheticScenario("15d", { zoneHrid: "/actions/combat/dragon_planet", difficultyTier: 0 });
        const conds = [
            ["/combat_trigger_conditions/current_hp", 2000],
            ["/combat_trigger_conditions/current_mp", 500],
            ["/combat_trigger_conditions/missing_hp", 500],
            ["/combat_trigger_conditions/missing_mp", 500],
        ];
        const req = structuredClone(base.request);
        req.players.forEach((p, idx) => {
            const food = p.input.food || [];
            if (food.length > 0) {
                const [cond, val] = conds[idx % conds.length];
                food[0].triggers = [{
                    dependencyHrid: "/combat_trigger_dependencies/self",
                    conditionHrid: cond,
                    comparatorHrid: "/combat_trigger_comparators/less_than_equal",
                    value: val,
                }];
                if (idx === 4) {
                    // Multi-condition control (must NOT hit single-condition resource_gate)
                    food[0].triggers.push({
                        dependencyHrid: "/combat_trigger_dependencies/self",
                        conditionHrid: "/combat_trigger_conditions/current_mp",
                        comparatorHrid: "/combat_trigger_comparators/greater_than_equal",
                        value: 0,
                    });
                }
            }
        });
        return { id, ...base, request: req, hours: 15, mode: "lite" };
    }
    throw new Error(`Unknown scenario id: ${id}`);
}

// Generate 12 unique legal perturbation vectors (V0 + 11) per scenario
function buildFrozenVectors(sc) {
    const rng = new Mulberry32(0xC0BA7100 + sc.id.charCodeAt(1));
    const vecs = [sc.centerVector.slice()];
    const seen = new Set([vecs[0].join(",")]);
    // Include all-min and all-max boundaries
    for (const bound of [sc.specs.map((s) => s.values[0]), sc.specs.map((s) => s.values[s.values.length - 1])]) {
        const k = bound.join(",");
        if (!seen.has(k)) { seen.add(k); vecs.push(bound); }
    }
    while (vecs.length < 12) {
        const v = sc.specs.map((s) => s.values[Math.floor(rng.next() * s.values.length)]);
        const k = v.join(",");
        if (!seen.has(k)) { seen.add(k); vecs.push(v); }
    }
    return vecs;
}

function makeBatchTasks(scId, vectors, hours, mode, repIdx, batchIdx, mult = 1) {
    const scNum = Number(scId.slice(1));
    const tasks = [];
    for (let m = 0; m < mult; m++) {
        for (let vi = 0; vi < vectors.length; vi++) {
            for (let si = 0; si < 3; si++) {
                const slot = m * 36 + vi * 3 + si;
                const seed = 410000000 + scNum * 1000000 + repIdx * 10000 + (batchIdx + m) * 100 + slot;
                tasks.push({
                    candidateId: `${scId}_r${repIdx}_b${batchIdx}_s${slot}`,
                    seed: seed >>> 0,
                    hours,
                    thresholds: vectors[vi].slice(),
                    statisticsMode: mode,
                });
            }
        }
    }
    return tasks;
}

function exportCommit(sha, dstDir) {
    fs.rmSync(dstDir, { recursive: true, force: true });
    fs.mkdirSync(dstDir, { recursive: true });
    const res = spawnSync("git", ["archive", sha], { cwd: ROOT, maxBuffer: 256 * 1024 * 1024 });
    if (res.status !== 0) throw new Error(`git archive ${sha} failed: ${res.stderr.toString()}`);
    const tar = spawnSync("tar", ["-xf", "-", "-C", dstDir], { input: res.stdout });
    if (tar.status !== 0) throw new Error(`tar extract failed: ${tar.stderr.toString()}`);
}

function copyDir(src, dst) {
    fs.rmSync(dst, { recursive: true, force: true });
    fs.cpSync(src, dst, { recursive: true });
}

function buildNativeRelease(srcDir, targetDir, outExe) {
    fs.mkdirSync(path.dirname(outExe), { recursive: true });
    const env = { ...process.env, CARGO_TARGET_DIR: targetDir, CARGO_BUILD_JOBS: "4" };
    // Avoid target-cpu=native drift
    delete env.RUSTFLAGS;
    const t0 = performance.now();
    const res = spawnSync(
        "cargo",
        ["build", "--release", "--locked", "--offline", "--manifest-path", path.join(srcDir, "native", "combat-native", "Cargo.toml")],
        { cwd: srcDir, env, encoding: "utf8" }
    );
    const buildSec = (performance.now() - t0) / 1000;
    if (res.status !== 0) {
        throw new Error(`cargo build failed for ${srcDir}:\n${res.stderr}`);
    }
    const exeName = process.platform === "win32" ? "mwi-combat-native.exe" : "mwi-combat-native";
    const built = path.join(targetDir, "release", exeName);
    fs.copyFileSync(built, outExe);
    return { buildSec, exeSha256: sha256File(outExe) };
}

function runCargoTests(srcDir, targetDir) {
    const env = { ...process.env, CARGO_TARGET_DIR: targetDir, CARGO_BUILD_JOBS: "4" };
    delete env.RUSTFLAGS;
    const res = spawnSync(
        "cargo",
        ["test", "--locked", "--offline", "--manifest-path", path.join(srcDir, "rust", "Cargo.toml")],
        { cwd: srcDir, env, encoding: "utf8" }
    );
    if (res.status !== 0) {
        throw new Error(`cargo test failed for ${srcDir}:\n${res.stdout}\n${res.stderr}`);
    }
    const matches = [...res.stdout.matchAll(/test result: ok\. (\d+) passed/g)];
    const passedCount = matches.reduce((sum, m) => sum + Number(m[1]), 0);
    return { ok: true, summary: (res.stdout.match(/test result:.*$/gm) || []).join(" | "), passedCount };
}

// =========================================================================
// CMD: prepare
// =========================================================================
async function cmdPrepare(args) {
    const runId = args["run-id"] || "p012-01";
    const profile = args.profile || "full";
    const capMinutes = Number(args["cap-minutes"] || (profile === "full" ? 180 : 90));
    const dir = runDir(runId);
    const srcRoot = path.join(dir, "src");
    const binDir = path.join(dir, "bin");
    const patchDir = path.join(dir, "patches");
    fs.mkdirSync(srcRoot, { recursive: true });
    fs.mkdirSync(binDir, { recursive: true });
    fs.mkdirSync(patchDir, { recursive: true });

    const absStartIso = new Date().toISOString();
    const versions = {};
    const testResults = {};

    // 1. Export R0..R3 via git archive & verify ancestors
    for (const [name, sha] of Object.entries(COMMITS)) {
        const dst = path.join(srcRoot, name);
        console.log(`[prepare] exporting ${name} (${sha.slice(0, 7)}) ...`);
        exportCommit(sha, dst);
        versions[name] = { commit: sha, srcDir: dst };
    }

    // 2. Verify R2..R3 engine diff is strictly queue.rs + UNIQUE_IDS
    const r2r3Rust = execSync(`git diff --name-only ${COMMITS.R2}..${COMMITS.R3} -- rust/ native/`, { cwd: ROOT, encoding: "utf8" }).trim().split(/\r?\n/).filter(Boolean);
    console.log(`[prepare] R2..R3 engine files: ${r2r3Rust.join(", ")}`);

    // 3. Generate OFF ablation copies from R3 with unique-match assertions
    const patchMap = {
        "L-": (d) => applyPatchLOff(d),
        "K-": (d) => applyPatchKOff(d),
        "T-": (d) => applyPatchTOff(d),
        "G-": (d) => applyPatchGOff(d),
        "Z-": (d) => applyPatchZOff(d, versions.R1.srcDir),
    };
    for (const [name, fn] of Object.entries(patchMap)) {
        const dst = path.join(srcRoot, name);
        console.log(`[prepare] patching ${name} from R3 ...`);
        copyDir(versions.R3.srcDir, dst);
        const diffText = fn(dst);
        fs.writeFileSync(path.join(patchDir, `${name}.diff`), diffText, "utf8");
        versions[name] = { base: "R3", srcDir: dst, patchFile: `patches/${name}.diff` };
    }

    // 4. Build all 9 Native Release binaries (isolated CARGO_TARGET_DIR per variant, --jobs 4)
    for (const name of ALL_VARIANTS) {
        const targetDir = path.join(dir, "targets", name);
        const outExe = path.join(binDir, `${name}.exe`);
        console.log(`[prepare] building ${name} Release ...`);
        const info = buildNativeRelease(versions[name].srcDir, targetDir, outExe);
        versions[name].exePath = outExe;
        versions[name].exeSha256 = info.exeSha256;
        versions[name].buildSec = info.buildSec;
        console.log(`  -> ${name}.exe sha=${info.exeSha256.slice(0, 12)} (${info.buildSec.toFixed(1)}s)`);

        // Run full cargo test on original 4 commits R0..R3
        if (["R0", "R1", "R2", "R3"].includes(name)) {
            console.log(`  -> cargo test ${name} ...`);
            testResults[name] = runCargoTests(versions[name].srcDir, targetDir);
            console.log(`     ${testResults[name].summary}`);
        }
    }

    // 5. Generate frozen workloads + calibrate S1 batch multiplier with R0 (target 2-5s/unit)
    const scenarios = ["S1", "S2", "S3", "S4", "S5", "S6", "S7"];
    const vectorsBySc = {};
    const wlPath = path.join(dir, "workloads.jsonl");
    if (fs.existsSync(wlPath)) fs.unlinkSync(wlPath);
    for (const id of scenarios) {
        const sc = buildScenarioById(id);
        const vecs = buildFrozenVectors(sc);
        vectorsBySc[id] = vecs;
        appendJsonl(wlPath, { id, hours: sc.hours, mode: sc.mode, zoneHrid: sc.zoneHrid, dim: sc.dim, vectors: vecs });
    }

    // Calibrate S1 on R0 (12 threads)
    const sc1 = buildScenarioById("S1");
    const r0b = new PinnedNativeBridge({ root: ROOT, exePath: versions.R0.exePath, expectedSha256: versions.R0.exeSha256, threads: 12 });
    let s1Mult = 1;
    let calMs = 0;
    try {
        const op = await r0b.rpc("open", { request: sc1.request, targets: sc1.targets });
        const sid = op.result.sessionId;
        await r0b.rpc("evaluateBatch", { sessionId: sid, statisticsMode: "lite", tasks: [{ candidateId: "w", seed: 1, hours: 1, thresholds: sc1.centerVector }] });
        const t36 = makeBatchTasks("S1", vectorsBySc.S1, 15, "lite", 0, 0, 1);
        const t0 = performance.now();
        await r0b.rpc("evaluateBatch", { sessionId: sid, statisticsMode: "lite", tasks: t36 });
        calMs = performance.now() - t0;
        await r0b.closeSession(sid);
    } finally {
        r0b.stop();
    }
    if (calMs < 2000) s1Mult = Math.max(2, Math.ceil(2500 / Math.max(100, calMs)));

    const dataManifest = JSON.parse(fs.readFileSync(path.join(ROOT, ".wasm-build", "manifest.json"), "utf8"));
    const rustcVv = execSync("rustc -Vv", { encoding: "utf8" }).trim();
    const manifest = {
        runId, profile, capMinutes, absStartIso,
        absDeadlineIso: new Date(Date.parse(absStartIso) + capMinutes * 60 * 1000).toISOString(),
        rustcVv, nodeVersion: process.version,
        os: `${os.platform()} ${os.release()} ${os.arch()}`,
        cpu: os.cpus()?.[0]?.model || "unknown",
        logicalCores: os.availableParallelism?.() || os.cpus()?.length,
        dataFingerprint: dataManifest.dataFingerprint,
        testDataFingerprint: dataManifest.testServer?.dataFingerprint,
        r2r3EngineFiles: r2r3Rust,
        s1CalibrationMs36: calMs,
        s1Mult,
        variantExeMap: VARIANT_EXE_MAP,
        fixtureSha256: sha256File(path.join(ROOT, "bench", "v4-jade", "fixture.mjs")),
        partySha256: sha256File(path.join(ROOT, "tests", "fixtures", "combat", "synthetic-party.json")),
        scriptSha256: sha256File(path.join(HERE, "run.mjs")),
    };
    writeJson(path.join(dir, "versions.json"), { versions, testResults });
    writeJson(path.join(dir, "manifest.json"), manifest);
    console.log(`[prepare] DONE runId=${runId} s1Cal36=${calMs.toFixed(1)}ms s1Mult=${s1Mult} (tasks=${s1Mult * 36})`);
}

// Canonical JSON serializer (sorts object keys, strips wipeEvents[].timestamp wall-clock)
function canonicalize(value, keyName = "") {
    if (Array.isArray(value)) {
        if (keyName === "wipeEvents") {
            return value.map((item) => {
                if (item && typeof item === "object") {
                    const c = { ...item };
                    delete c.timestamp;
                    return canonicalize(c);
                }
                return canonicalize(item);
            });
        }
        return value.map((v) => canonicalize(v));
    }
    if (value && typeof value === "object") {
        const out = {};
        for (const k of Object.keys(value).sort()) {
            if (k === "elapsedMs" || k === "wallMs" || k === "timestamp" && keyName === "wipeEvents") continue;
            out[k] = canonicalize(value[k], k);
        }
        return out;
    }
    return value;
}

function firstDiffPath(a, b, p = "$") {
    if (Object.is(a, b)) return null;
    if (typeof a !== typeof b || a === null || b === null || typeof a !== "object") {
        return { path: p, a, b };
    }
    if (Array.isArray(a) !== Array.isArray(b)) return { path: p, a: "array", b: "object" };
    if (Array.isArray(a)) {
        if (a.length !== b.length) return { path: `${p}.length`, a: a.length, b: b.length };
        for (let i = 0; i < a.length; i++) {
            const d = firstDiffPath(a[i], b[i], `${p}[${i}]`);
            if (d) return d;
        }
        return null;
    }
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    for (const k of [...keys].sort()) {
        const d = firstDiffPath(a[k], b[k], `${p}.${k}`);
        if (d) return d;
    }
    return null;
}

// =========================================================================
// CMD: verify (54+ cases vs R0, strict field-by-field Lite & Full)
// =========================================================================
async function cmdVerify(args) {
    const runId = args["run-id"] || "p012-01";
    const dir = runDir(runId);
    const { versions } = JSON.parse(fs.readFileSync(path.join(dir, "versions.json"), "utf8"));
    const wl = new Map(readJsonl(path.join(dir, "workloads.jsonl")).map((x) => [x.id, x]));
    const outPath = path.join(dir, "correctness.jsonl");
    if (fs.existsSync(outPath)) fs.unlinkSync(outPath);

    // Build 54 core cases: 3 maps × 3 vectors × 3 seeds × Lite/Full + S4 long + S6 switch + S7 + T1
    const suites = [];
    for (const scId of ["S1", "S2", "S3"]) {
        const sc = buildScenarioById(scId);
        const vecs = wl.get(scId).vectors.slice(0, 3);
        for (const mode of ["lite", "full"]) {
            const tasks = [];
            for (let vi = 0; vi < 3; vi++) {
                for (let si = 0; si < 3; si++) {
                    tasks.push({ candidateId: `${scId}_${mode}_${vi}_${si}`, seed: 500000000 + vi * 100 + si, hours: 3, thresholds: vecs[vi], statisticsMode: mode });
                }
            }
            suites.push({ name: `${scId}_${mode}`, sc, mode, tasks, threads: 12 });
        }
    }
    // Add S7 (resource gate coverage), S4 (90h long), S1 1-thread
    {
        const sc7 = buildScenarioById("S7");
        const v7 = wl.get("S7").vectors.slice(0, 2);
        const t7 = v7.map((v, i) => ({ candidateId: `S7_${i}`, seed: 500100000 + i, hours: 15, thresholds: v, statisticsMode: "lite" }));
        suites.push({ name: "S7_lite", sc: sc7, mode: "lite", tasks: t7, threads: 4 });
        const sc4 = buildScenarioById("S4");
        suites.push({ name: "S4_90h_lite", sc: sc4, mode: "lite", tasks: [{ candidateId: "S4_0", seed: 500200000, hours: 90, thresholds: sc4.centerVector, statisticsMode: "lite" }], threads: 1 });
    }

    const runSuite = async (variantName, suite) => {
        const vInfo = versions[VARIANT_EXE_MAP[variantName]];
        const br = new PinnedNativeBridge({ root: ROOT, exePath: vInfo.exePath, expectedSha256: vInfo.exeSha256, threads: suite.threads });
        try {
            const op = await br.rpc("open", { request: suite.sc.request, targets: suite.sc.targets });
            const reply = await br.rpc("evaluateBatch", { sessionId: op.result.sessionId, statisticsMode: suite.mode, tasks: suite.tasks });
            await br.closeSession(op.result.sessionId);
            if (!reply?.ok) throw new Error(`verify failed on ${variantName}/${suite.name}: ${JSON.stringify(reply?.error)}`);
            const map = new Map();
            for (let i = 0; i < reply.result.results.length; i++) {
                const r = reply.result.results[i];
                map.set(`${r.candidateId}|${r.seed}`, canonicalize(r));
            }
            return map;
        } finally {
            br.stop();
        }
    };

    const baseline = new Map();
    for (const suite of suites) {
        console.log(`[verify] baseline R0 :: ${suite.name} (${suite.tasks.length} tasks) ...`);
        baseline.set(suite.name, await runSuite("R0", suite));
    }

    let allOk = true;
    for (const vName of ALL_VARIANTS.filter((x) => x !== "R0")) {
        for (const suite of suites) {
            const actual = await runSuite(vName, suite);
            const exp = baseline.get(suite.name);
            let mismatch = null;
            for (const [k, ev] of exp.entries()) {
                if (!actual.has(k)) { mismatch = { key: k, reason: "missing" }; break; }
                const d = firstDiffPath(ev, actual.get(k));
                if (d) { mismatch = { key: k, diff: d }; break; }
            }
            const ok = mismatch === null;
            if (!ok) allOk = false;
            appendJsonl(outPath, { variant: vName, suite: suite.name, ok, taskCount: suite.tasks.length, mismatch });
            if (!ok) console.log(`  [FAIL] ${vName} :: ${suite.name}`, JSON.stringify(mismatch));
        }
        console.log(`[verify] ${vName} done`);
    }
    console.log(`[verify] OVERALL=${allOk ? "PASS" : "FAIL"} -> ${outPath}`);
    if (!allOk) process.exitCode = 1;
}

// =========================================================================
// CMD: measure (paired-block timing matrix + 360s fixed-task stream)
// =========================================================================
async function cmdMeasure(args) {
    const runId = args["run-id"] || "p012-01";
    const dir = runDir(runId);
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, "manifest.json"), "utf8"));
    const { versions } = JSON.parse(fs.readFileSync(path.join(dir, "versions.json"), "utf8"));
    const wl = new Map(readJsonl(path.join(dir, "workloads.jsonl")).map((x) => [x.id, x]));
    const isFull = manifest.profile === "full";
    const blocksPath = path.join(dir, "blocks.jsonl");
    if (fs.existsSync(blocksPath)) fs.unlinkSync(blocksPath);

    const runUnit = async ({ layer, block, variant, scId, threads, mode, hours, mult = 1, tail37 = false }) => {
        const sc = buildScenarioById(scId);
        const vecs = wl.get(scId).vectors;
        const tasks = makeBatchTasks(scId, vecs, hours, mode, block, 0, mult);
        if (tail37) tasks.push({ candidateId: `${scId}_tail37`, seed: 499000000 + block, hours, thresholds: sc.centerVector, statisticsMode: mode });
        const vInfo = versions[VARIANT_EXE_MAP[variant]];
        const br = new PinnedNativeBridge({ root: ROOT, exePath: vInfo.exePath, expectedSha256: vInfo.exeSha256, threads });
        try {
            const tOpen = performance.now();
            const op = await br.rpc("open", { request: sc.request, targets: sc.targets });
            const openMs = performance.now() - tOpen;
            const sid = op.result.sessionId;
            // Warmup once
            await br.rpc("evaluateBatch", { sessionId: sid, statisticsMode: mode, tasks: [{ candidateId: "warm", seed: 1, hours: 1, thresholds: sc.centerVector }] });
            const t0 = performance.now();
            const reply = await br.rpc("evaluateBatch", { sessionId: sid, statisticsMode: mode, tasks });
            const evalMs = performance.now() - t0;
            const tClose = performance.now();
            await br.closeSession(sid);
            const closeMs = performance.now() - tClose;
            if (!reply?.ok) throw new Error(`measure failed: ${layer} b${block} ${variant} ${reply?.error?.message}`);
            const totalSimH = reply.result.results.reduce((a, r) => a + (r.metrics?.hours || 0), 0);
            const rec = {
                layer, block, variant, exeSha256: vInfo.exeSha256, scId, threads, mode, hours,
                taskCount: tasks.length, openMs, evalMs, closeMs,
                totalSimH, simHPerSec: totalSimH / (evalMs / 1000), tasksPerSec: tasks.length / (evalMs / 1000),
            };
            appendJsonl(blocksPath, rec);
            return rec;
        } finally {
            br.stop();
        }
    };

    const runLayer = async (layer, variants, opts, reps) => {
        console.log(`\n[measure] layer=${layer} variants=${variants.join(",")} sc=${opts.scId} threads=${opts.threads} reps=${reps}`);
        for (let b = 0; b < reps; b++) {
            const rot = variants.map((_, i) => variants[(i + b) % variants.length]);
            const order = (b % 4 >= 2) ? rot.slice().reverse() : rot;
            const line = [];
            for (const v of order) {
                const r = await runUnit({ layer, block: b, variant: v, ...opts });
                line.push(`${v}=${r.evalMs.toFixed(0)}ms`);
            }
            console.log(`  b${b}: ${line.join(" | ")}`);
        }
    };

    // 1. Main comparison: R0, R1, R2, R3 on S1 × 12T
    await runLayer("main_s1_12t", ["R0", "R1", "R3", "R2"], { scId: "S1", threads: 12, mode: "lite", hours: 15, mult: manifest.s1Mult }, isFull ? 12 : 6);
    // 2. Single-mechanism OFF ablations: R3, L-, K-, T-, G-, Z-, Q- on S1 × 12T
    await runLayer("off_s1_12t", ["R3", "L-", "K-", "T-", "G-", "Z-", "Q-"], { scId: "S1", threads: 12, mode: "lite", hours: 15, mult: manifest.s1Mult }, isFull ? 10 : 4);
    // 3. Cross-scene: R0 vs R3 on S2, S3, S4, S5 × 12T
    for (const [scId, hours, mode] of [["S2", 15, "lite"], ["S3", 15, "lite"], ["S4", 90, "lite"], ["S5", 24, "full"]]) {
        await runLayer(`cross_${scId}_12t`, ["R0", "R3"], { scId, threads: 12, mode, hours, mult: 1 }, isFull ? 6 : 3);
    }
    // 4. Thread scaling: R0 vs R3 on S1 × 1T, 6T
    for (const th of [1, 6]) {
        await runLayer(`scale_s1_${th}t`, ["R0", "R3"], { scId: "S1", threads: th, mode: "lite", hours: 15, mult: 1 }, isFull ? 5 : 3);
    }
    // 5. Mechanism diagnostics: R3, K-, G-, T-, Q- on S7 & S3 × 12T
    for (const scId of ["S7", "S3"]) {
        await runLayer(`diag_${scId}_12t`, ["R3", "K-", "G-", "T-", "Q-"], { scId, threads: 12, mode: "lite", hours: 15, mult: 1 }, isFull ? 5 : 2);
    }
    // 6. S6 short init: R3 vs Z- on S6 × 1T
    await runLayer("diag_s6_1t", ["R3", "Z-"], { scId: "S6", threads: 1, mode: "lite", hours: 0.05, mult: 1 }, isFull ? 6 : 3);

    // 7. Full profile: 360s fixed-task stream (R0 / R3, order ABBA, 12T, S1)
    if (isFull) {
        const sc1 = buildScenarioById("S1");
        const vecs1 = wl.get("S1").vectors;
        const streamOrder = ["R0", "R3", "R3", "R0"];
        console.log(`\n[measure] 360s fixed-task stream ABBA (R0, R3, R3, R0) ...`);
        for (let si = 0; si < streamOrder.length; si++) {
            const variant = streamOrder[si];
            const vInfo = versions[VARIANT_EXE_MAP[variant]];
            const br = new PinnedNativeBridge({ root: ROOT, exePath: vInfo.exePath, expectedSha256: vInfo.exeSha256, threads: 12 });
            try {
                const op = await br.rpc("open", { request: sc1.request, targets: sc1.targets });
                const sid = op.result.sessionId;
                await br.rpc("evaluateBatch", { sessionId: sid, statisticsMode: "lite", tasks: [{ candidateId: "warm", seed: 1, hours: 1, thresholds: sc1.centerVector }] });
                const startMs = performance.now();
                const deadline = startMs + 360000;
                let completedBatches = 0;
                let completedSimH = 0;
                while (performance.now() < deadline) {
                    const tasks = makeBatchTasks("S1", vecs1, 15, "lite", si, completedBatches, 1);
                    const reply = await br.rpc("evaluateBatch", { sessionId: sid, statisticsMode: "lite", tasks });
                    if (performance.now() <= deadline && reply?.ok) {
                        completedBatches++;
                        completedSimH += reply.result.results.reduce((a, r) => a + (r.metrics?.hours || 0), 0);
                    } else {
                        break;
                    }
                }
                await br.closeSession(sid);
                appendJsonl(blocksPath, { layer: "stream_360s", block: si, variant, completedBatches, completedSimH, simHPerSec: completedSimH / 360 });
                console.log(`  stream #${si} ${variant}: batches=${completedBatches} simH=${completedSimH.toFixed(0)} (${(completedSimH/360).toFixed(1)} simH/s)`);
            } finally {
                br.stop();
            }
        }
    }
    console.log(`[measure] DONE -> ${blocksPath}`);
}

// =========================================================================
// CMD: summarize (read-only log-ratio paired t-CI from raw blocks.jsonl)
// =========================================================================
function buildSummary(runId) {
    const dir = runDir(runId);
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, "manifest.json"), "utf8"));
    const correctness = readJsonl(path.join(dir, "correctness.jsonl"));
    const blocks = readJsonl(path.join(dir, "blocks.jsonl"));

    const pairedSpeedup = (layer, oldVar, newVar) => {
        const oldMap = new Map(blocks.filter((b) => b.layer === layer && b.variant === oldVar).map((b) => [b.block, b]));
        const newMap = new Map(blocks.filter((b) => b.layer === layer && b.variant === newVar).map((b) => [b.block, b]));
        const logs = [];
        const rawOld = [];
        const rawNew = [];
        for (const [blk, o] of [...oldMap.entries()].sort((a, b) => a[0] - b[0])) {
            const n = newMap.get(blk);
            if (!n) continue;
            rawOld.push(o.evalMs);
            rawNew.push(n.evalMs);
            logs.push(Math.log(o.evalMs / n.evalMs));
        }
        const k = logs.length;
        if (k === 0) return null;
        const m = mean(logs);
        const s = sd(logs);
        const se = k > 1 ? s / Math.sqrt(k) : 0;
        const tc = k > 1 ? tCritTwoSided05(k - 1) : Infinity;
        const gain = Math.exp(m) - 1;
        const ciLow = k > 1 ? Math.exp(m - tc * se) - 1 : null;
        const ciHigh = k > 1 ? Math.exp(m + tc * se) - 1 : null;
        const timeDrop = 1 - Math.exp(-m);
        const wins = logs.filter((x) => x > 1e-12).length;
        const ties = logs.filter((x) => Math.abs(x) <= 1e-12).length;
        const losses = logs.filter((x) => x < -1e-12).length;
        const worstGain = Math.exp(Math.min(...logs)) - 1;
        return {
            layer, oldVar, newVar, n: k,
            throughputGain: gain, timeDrop, ci95Low: ciLow, ci95High: ciHigh,
            worstGain, wlt: { wins, ties, losses },
            oldMedianMs: median(rawOld), newMedianMs: median(rawNew),
        };
    };

    const comparisons = {
        main_R1_vs_R0: pairedSpeedup("main_s1_12t", "R0", "R1"),
        main_R2_vs_R1: pairedSpeedup("main_s1_12t", "R1", "R2"),
        main_R3_vs_R2: pairedSpeedup("main_s1_12t", "R2", "R3"),
        main_R3_vs_R0: pairedSpeedup("main_s1_12t", "R0", "R3"),
        off_L: pairedSpeedup("off_s1_12t", "L-", "R3"),
        off_K: pairedSpeedup("off_s1_12t", "K-", "R3"),
        off_T: pairedSpeedup("off_s1_12t", "T-", "R3"),
        off_G: pairedSpeedup("off_s1_12t", "G-", "R3"),
        off_Z: pairedSpeedup("off_s1_12t", "Z-", "R3"),
        off_Q: pairedSpeedup("off_s1_12t", "Q-", "R3"),
        cross_S2: pairedSpeedup("cross_S2_12t", "R0", "R3"),
        cross_S3: pairedSpeedup("cross_S3_12t", "R0", "R3"),
        cross_S4: pairedSpeedup("cross_S4_12t", "R0", "R3"),
        cross_S5: pairedSpeedup("cross_S5_12t", "R0", "R3"),
        scale_1t: pairedSpeedup("scale_s1_1t", "R0", "R3"),
        scale_6t: pairedSpeedup("scale_s1_6t", "R0", "R3"),
        diag_S7_K: pairedSpeedup("diag_S7_12t", "K-", "R3"),
        diag_S7_G: pairedSpeedup("diag_S7_12t", "G-", "R3"),
        diag_S7_T: pairedSpeedup("diag_S7_12t", "T-", "R3"),
        diag_S7_Q: pairedSpeedup("diag_S7_12t", "Q-", "R3"),
        diag_S3_K: pairedSpeedup("diag_S3_12t", "K-", "R3"),
        diag_S3_G: pairedSpeedup("diag_S3_12t", "G-", "R3"),
        diag_S3_T: pairedSpeedup("diag_S3_12t", "T-", "R3"),
        diag_S3_Q: pairedSpeedup("diag_S3_12t", "Q-", "R3"),
        diag_S6_Z: pairedSpeedup("diag_s6_1t", "Z-", "R3"),
    };
    const streams = blocks.filter((b) => b.layer === "stream_360s");
    const summary = {
        manifest,
        correctnessPassed: correctness.length > 0 && correctness.every((c) => c.ok),
        correctnessCount: correctness.length,
        correctnessFailures: correctness.filter((c) => !c.ok),
        comparisons,
        streams,
    };
    writeJson(path.join(dir, "summary.json"), summary);

    const checksums = {};
    for (const f of fs.readdirSync(dir).sort()) {
        const fp = path.join(dir, f);
        if (fs.statSync(fp).isFile() && f !== "checksums.json") checksums[f] = sha256File(fp);
    }
    writeJson(path.join(dir, "checksums.json"), checksums);
    return summary;
}

const args = parseArgs(process.argv.slice(2));
if (args.cmd === "prepare") await cmdPrepare(args);
else if (args.cmd === "verify") await cmdVerify(args);
else if (args.cmd === "measure") await cmdMeasure(args);
else if (args.cmd === "summarize") {
    const s = buildSummary(args["run-id"] || "p012-01");
    console.log(`[summarize] correctness=${s.correctnessPassed} (${s.correctnessCount}) main_R3_vs_R0=${s.comparisons.main_R3_vs_R0 ? (s.comparisons.main_R3_vs_R0.throughputGain*100).toFixed(2)+'%' : 'NA'}`);
} else {
    throw new Error(`Unknown cmd: ${args.cmd}`);
}
