// Exact unique-match OFF ablation patch generators for R3 (9d4e3c5) copies.
// Never modifies the main working tree; operates only on exported directories.

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

export function sha256File(filePath) {
    return crypto.createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
}

function replaceUnique(text, fileLabel, cutName, target, replacement) {
    const first = text.indexOf(target);
    if (first < 0) throw new Error(`[patch:${cutName}] Target not found in ${fileLabel}`);
    const second = text.indexOf(target, first + target.length);
    if (second >= 0) throw new Error(`[patch:${cutName}] Target not unique in ${fileLabel}`);
    const next = text.slice(0, first) + replacement + text.slice(first + target.length);
    const diff = `=== ${fileLabel} :: ${cutName} ===\n- ${target.replace(/\r?\n/g, "\n- ")}\n+ ${replacement.replace(/\r?\n/g, "\n+ ")}\n`;
    return { text: next, diff };
}

function editFile(rootDir, relPath, cuts) {
    const fp = path.join(rootDir, relPath);
    const raw = fs.readFileSync(fp, "utf8");
    const eol = raw.includes("\r\n") ? "\r\n" : "\n";
    const beforeSha = crypto.createHash("sha256").update(raw).digest("hex");
    let code = raw;
    const diffs = [];
    for (const cut of cuts) {
        const t = cut.target.replace(/\n/g, eol);
        const r = cut.replacement.replace(/\n/g, eol);
        const res = replaceUnique(code, relPath, cut.name, t, r);
        code = res.text;
        diffs.push(res.diff);
    }
    fs.writeFileSync(fp, code, "utf8");
    return `File: ${relPath} (base sha256=${beforeSha})\n${diffs.join("\n")}`;
}

// L−: remove enable_search_lite call in native/combat-native/src/model.rs (keep Lite serializer!)
export function applyPatchLOff(targetDir) {
    return editFile(targetDir, "native/combat-native/src/model.rs", [
        {
            name: "disable-search-lite",
            target: `    if job.lite {\n        run.enable_search_lite();\n    }\n`,
            replacement: ``,
        },
    ]);
}

// K−: remove cooling category field, check, writeback, invalidation, and cooling white-box assertion
export function applyPatchKOff(targetDir) {
    const d1 = editFile(targetDir, "rust/combat-core/src/runtime_unit.rs", [
        {
            name: "remove-cooling-field",
            target: `    // Per category: attribute revision, both haste values and earliest ready time.\n    pub(crate) cooling: [std::cell::Cell<Option<(u64, u64, u64, f64)>>; 2],\n`,
            replacement: ``,
        },
        {
            name: "remove-cooling-init-player",
            target: `            abilities,\n            cooling: Default::default(),\n`,
            replacement: `            abilities,\n`,
        },
        {
            name: "remove-cooling-reset",
            target: `        self.cooling = Default::default();\n`,
            replacement: ``,
        },
        {
            name: "remove-cooling-init-monster",
            target: `            fortify_until: 0.0,\n            cooling: Default::default(),\n`,
            replacement: `            fortify_until: 0.0,\n`,
        },
    ]);
    // Note: MonsterTemplate also has `cooling: Default::default(),` — handle carefully:
    const rtPath = path.join(targetDir, "rust/combat-core/src/runtime_unit.rs");
    const rtCheck = fs.readFileSync(rtPath, "utf8");
    if (rtCheck.includes("cooling:")) {
        throw new Error("[patch:K-] Residual cooling reference in runtime_unit.rs");
    }
    const d2 = editFile(targetDir, "rust/combat-core/src/encounter.rs", [
        {
            name: "remove-cooling-check",
            target: `        let cache = &unit.cooling[drink as usize];\n        let revision = unit.attributes.revision;\n        let food = stats.food_haste.to_bits();\n        let drinks = stats.drink_concentration.to_bits();\n        if let Some((rev, f, d, until)) = cache.get() {\n            if self.time < until && rev == revision && f == food && d == drinks {\n                return Ok(None);\n            }\n        }\n        let mut earliest = f64::INFINITY;\n`,
            replacement: ``,
        },
        {
            name: "restore-ready-at",
            target: `            let ready_at = item.ready_at(revision, haste);\n            if ready_at > self.time {\n                earliest = earliest.min(ready_at);\n                continue;\n            }\n            // Ready items must be reconsidered even at the same timestamp.\n            earliest = f64::NEG_INFINITY;\n`,
            replacement: `            let ready_at = item.ready_at(unit.attributes.revision, haste);\n            if ready_at > self.time {\n                continue;\n            }\n`,
        },
        {
            name: "remove-cooling-writeback",
            target: `        // Suffix scans cannot establish a lower bound for earlier slots.\n        if from == 0 && earliest > self.time {\n            cache.set(Some((revision, food, drinks, earliest)));\n        }\n`,
            replacement: ``,
        },
        {
            name: "remove-cooling-invalidation",
            target: `        unit.cooling[drink as usize].set(None);\n`,
            replacement: ``,
        },
    ]);
    return `${d1}\n${d2}`;
}

// T−: restore eager `let target = self.first_target(enemies);` before trigger loop in encounter.rs
export function applyPatchTOff(targetDir) {
    return editFile(targetDir, "rust/combat-core/src/encounter.rs", [
        {
            name: "restore-eager-first-target",
            target: `        // Only Target reads the first enemy, including in can_upgrade_buff.\n        // Cache absence as well as presence within this read-only evaluation.\n        let mut first = None;\n        let mut active = true;\n        // The original loop evaluates all trigger conditions even after one fails.\n        for trigger in triggers {\n            let target = if trigger.dependency == TriggerDependency::Target {\n                *first.get_or_insert_with(|| self.first_target(enemies))\n            } else {\n                None\n            };\n`,
            replacement: `        let target = self.first_target(enemies);\n        let mut active = true;\n        // The original loop evaluates all trigger conditions even after one fails.\n        for trigger in triggers {\n`,
        },
    ]);
}

// G−: remove resource_gate & rejected_value from actions.rs and encounter.rs
export function applyPatchGOff(targetDir) {
    const d1 = editFile(targetDir, "rust/combat-core/src/actions.rs", [
        {
            name: "remove-resource-gate-fields",
            target: `    // Only single, infallible self-resource conditions can reuse a negative result.\n    pub(crate) resource_gate: Option<TriggerCondition>,\n    pub(crate) rejected_value: std::cell::Cell<Option<u64>>,\n`,
            replacement: ``,
        },
        {
            name: "remove-resource-gate-reset",
            target: `        self.resource_gate = None;\n        self.rejected_value.set(None);\n`,
            replacement: ``,
        },
        {
            name: "remove-resource-gate-init",
            target: `            resource_gate: match def.triggers.as_slice() {\n                [t] if t.guaranteed_infallible\n                    && t.dependency == TriggerDependency::SelfUnit\n                    && matches!(\n                        t.condition,\n                        TriggerCondition::CurrentHp\n                            | TriggerCondition::CurrentMp\n                            | TriggerCondition::MissingHp\n                            | TriggerCondition::MissingMp\n                    ) =>\n                {\n                    Some(t.condition)\n                }\n                _ => None,\n            },\n            rejected_value: std::cell::Cell::new(None),\n`,
            replacement: ``,
        },
    ]);
    const d2 = editFile(targetDir, "rust/combat-core/src/encounter.rs", [
        {
            name: "remove-resource-gate-check",
            target: `            let key = item.resource_gate.map(|condition| {\n                let d = &unit.attributes.details;\n                match condition {\n                    TriggerCondition::CurrentHp => d.current_hitpoints,\n                    TriggerCondition::CurrentMp => d.current_manapoints,\n                    TriggerCondition::MissingHp => d.max_hitpoints - d.current_hitpoints,\n                    TriggerCondition::MissingMp => d.max_manapoints - d.current_manapoints,\n                    _ => unreachable!(),\n                }\n                .to_bits()\n            });\n            if key.is_some() && item.rejected_value.get() == key {\n                continue;\n            }\n`,
            replacement: ``,
        },
        {
            name: "remove-resource-gate-write",
            target: `            if key.is_some() {\n                item.rejected_value.set(key);\n            }\n`,
            replacement: ``,
        },
    ]);
    return `${d1}\n${d2}`;
}

// Z−: restore data.rs and zone.rs verbatim from R1 export directory
export function applyPatchZOff(targetDir, r1Dir) {
    const files = ["rust/combat-core/src/data.rs", "rust/combat-core/src/zone.rs"];
    const notes = [];
    for (const rel of files) {
        const src = path.join(r1Dir, rel);
        const dst = path.join(targetDir, rel);
        const before = sha256File(dst);
        fs.copyFileSync(src, dst);
        const after = sha256File(dst);
        notes.push(`Restored ${rel} from R1 (before=${before} after=${after})`);
    }
    return notes.join("\n");
}
