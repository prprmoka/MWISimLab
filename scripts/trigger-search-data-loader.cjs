// Project only zone/monster HP fields used by triggerOptimizerCore.computeZoneHpProfile.
function projectSpawnList(list, keepStrength = false) {
    if (!Array.isArray(list)) return [];
    return list.map((s) => {
        const entry = {
            combatMonsterHrid: s.combatMonsterHrid,
            difficultyTier: s.difficultyTier,
        };
        if (keepStrength && s.strength !== undefined) entry.strength = s.strength;
        return entry;
    });
}

function projectRandomInfo(info) {
    if (!info || typeof info !== "object") return info;
    return {
        maxSpawnCount: info.maxSpawnCount,
        maxTotalStrength: info.maxTotalStrength,
        spawns: projectSpawnList(info.spawns, true),
    };
}

module.exports = function triggerSearchDataLoader(source) {
    const parsed = JSON.parse(source);
    const out = Object.create(null);

    if (this.resourcePath.endsWith("combatMonsterDetailMap.json")) {
        for (const [hrid, def] of Object.entries(parsed)) {
            const details = def?.combatDetails;
            if (!details) continue;
            const stats = details.combatStats;
            out[hrid] = {
                combatDetails: {
                    staminaLevel: details.staminaLevel,
                    combatStats: {
                        maxHitpoints: stats?.maxHitpoints,
                        maxHitpointsRatio: stats?.maxHitpointsRatio,
                    },
                },
            };
        }
        return JSON.stringify(out);
    }

    for (const [hrid, def] of Object.entries(parsed)) {
        const zoneInfo = def?.combatZoneInfo;
        if (!zoneInfo) continue;
        if (zoneInfo.isDungeon && zoneInfo.dungeonInfo) {
            const dInfo = zoneInfo.dungeonInfo;
            const projected = {
                isDungeon: true,
                dungeonInfo: {},
            };
            if (dInfo.fixedSpawnsMap) {
                const fixed = Object.create(null);
                for (const [wave, list] of Object.entries(dInfo.fixedSpawnsMap)) {
                    fixed[wave] = projectSpawnList(list, false);
                }
                projected.dungeonInfo.fixedSpawnsMap = fixed;
            }
            if (dInfo.randomSpawnInfoMap) {
                const randMap = Object.create(null);
                for (const [key, info] of Object.entries(dInfo.randomSpawnInfoMap)) {
                    randMap[key] = projectRandomInfo(info);
                }
                projected.dungeonInfo.randomSpawnInfoMap = randMap;
            }
            if (dInfo.randomSpawnInfo) {
                projected.dungeonInfo.randomSpawnInfo = projectRandomInfo(dInfo.randomSpawnInfo);
            }
            out[hrid] = { combatZoneInfo: projected };
        } else if (zoneInfo.fightInfo) {
            const fInfo = zoneInfo.fightInfo;
            const projected = { fightInfo: {} };
            if (fInfo.randomSpawnInfo) {
                projected.fightInfo.randomSpawnInfo = projectRandomInfo(fInfo.randomSpawnInfo);
            }
            if (Array.isArray(fInfo.bossSpawns)) {
                projected.fightInfo.bossSpawns = projectSpawnList(fInfo.bossSpawns, false);
            }
            out[hrid] = { combatZoneInfo: projected };
        }
    }
    return JSON.stringify(out);
};
