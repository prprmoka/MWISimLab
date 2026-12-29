// ==UserScript==
// @name         MWI Combat Simulator Bridge (c1 Enhanced)
// @name:zh-CN   MWI 战斗模拟器桥接脚本 (c1 增强版)
// @namespace    https://github.com/c12597259/MWICombatSimulatorTest
// @version      2.1.7
// @description  Lightweight zero-lag read-only bridge that captures MWI character, party, teammate profiles, talismans, and combat shrines via filtered WebSocket hooks (compatible with MWITools cache).
// @description:zh-CN 轻量零卡顿只读桥接脚本：通过消息类型预过滤监听 WebSocket，捕获自身/队伍/队友资料/符石/战斗神龛（并兼容 MWITools 缓存），供本战斗模拟器一键导入。
// @match        https://www.milkywayidle.com/*
// @match        https://test.milkywayidle.com/*
// @match        https://www.milkywayidlecn.com/*
// @match        https://milkywayidlecn.com/*
// @match        https://prprmoka.github.io/MWISimLab
// @match        https://prprmoka.github.io/MWISimLab/*
// @match        https://prprmoka.github.io/mwisimlab/*
// @match        http://localhost:*/*
// @match        http://127.0.0.1:*/*
// @updateURL    https://raw.githubusercontent.com/prprmoka/MWISimLab/feat/trigger-opt-fast/userscripts/mwi-sim-bridge.user.js
// @downloadURL  https://raw.githubusercontent.com/prprmoka/MWISimLab/feat/trigger-opt-fast/userscripts/mwi-sim-bridge.user.js
// @run-at       document-start
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        unsafeWindow
// ==/UserScript==

(function () {
    "use strict";

    const KEYS = {
        CHAR: "mwi_sim_bridge_char_v2",
        PARTY: "mwi_sim_bridge_party_v2",
        PROFILES: "mwi_sim_bridge_profiles_v2",
        SHRINES: "mwi_sim_bridge_shrines_v2",
        BATTLE: "mwi_sim_bridge_battle_v2",
        SHOP_ITEMS: "mwi_sim_bridge_shop_items_v1",
        GUILD_SCORE: "mwi_sim_bridge_guild_score_v1",
    };

    const DUNGEON_TOKEN_SET = new Set([
        "/items/chimerical_token",
        "/items/sinister_token",
        "/items/enchanted_token",
        "/items/pirate_token",
        "/items/constellation_token",
    ]);

    const GAME_SOCKET_HOSTS = [
        "api.milkywayidle.com/ws",
        "api-test.milkywayidle.com/ws",
        "api.milkywayidlecn.com/ws",
        "api-test.milkywayidlecn.com/ws",
    ];

    const CAPTURE_TYPES = [
        "init_client_data",
        "init_character_data",
        "party_updated",
        "profile_shared",
        "new_battle",
        "guild_updated",
        "guild_buffs_updated",
        "talismans_updated",
    ];

    const CAPTURE_TYPE_SET = new Set(CAPTURE_TYPES);

    const SPECIAL_ABILITIES = new Set([
        "/abilities/critical_aura",
        "/abilities/fierce_aura",
        "/abilities/guardian_aura",
        "/abilities/insanity",
        "/abilities/invincible",
        "/abilities/mystic_aura",
        "/abilities/promote",
        "/abilities/revive",
        "/abilities/speed_aura",
        "/abilities/aqua_aura",
        "/abilities/flame_aura",
        "/abilities/sylvan_aura",
    ]);

    const DUNGEON_ZONES = new Set([
        "/actions/combat/chimerical_den",
        "/actions/combat/enchanted_fortress",
        "/actions/combat/pirate_cove",
        "/actions/combat/sinister_circus",
        "/actions/combat/constellation_temple",
    ]);

    const BLANK_PLAYER_JSON = JSON.stringify({
        player: {
            attackLevel: 1,
            magicLevel: 1,
            meleeLevel: 1,
            rangedLevel: 1,
            defenseLevel: 1,
            staminaLevel: 1,
            intelligenceLevel: 1,
            equipment: [],
        },
        food: { "/action_types/combat": [{ itemHrid: "" }, { itemHrid: "" }, { itemHrid: "" }] },
        drinks: { "/action_types/combat": [{ itemHrid: "" }, { itemHrid: "" }, { itemHrid: "" }] },
        abilities: [
            { abilityHrid: "", level: "1" },
            { abilityHrid: "", level: "1" },
            { abilityHrid: "", level: "1" },
            { abilityHrid: "", level: "1" },
            { abilityHrid: "", level: "1" },
        ],
        triggerMap: {},
        zone: "/actions/combat/fly",
        simulationTime: "100",
        houseRooms: {
            "/house_rooms/dairy_barn": 0,
            "/house_rooms/garden": 0,
            "/house_rooms/log_shed": 0,
            "/house_rooms/forge": 0,
            "/house_rooms/workshop": 0,
            "/house_rooms/sewing_parlor": 0,
            "/house_rooms/kitchen": 0,
            "/house_rooms/brewery": 0,
            "/house_rooms/laboratory": 0,
            "/house_rooms/observatory": 0,
            "/house_rooms/dining_room": 0,
            "/house_rooms/library": 0,
            "/house_rooms/dojo": 0,
            "/house_rooms/gym": 0,
            "/house_rooms/armory": 0,
            "/house_rooms/archery_range": 0,
            "/house_rooms/mystical_study": 0,
        },
    });

    const MAX_SAVED_PROFILES = 30;
    const COMBAT_SKILLS = new Set([
        "/skills/stamina",
        "/skills/intelligence",
        "/skills/attack",
        "/skills/melee",
        "/skills/defense",
        "/skills/ranged",
        "/skills/magic",
    ]);

    const host = location.hostname;
    const isGameHost = host.includes("milkywayidle");

    function readJson(key, fallback) {
        try {
            const raw = GM_getValue(key, null);
            if (!raw) return fallback;
            return typeof raw === "string" ? JSON.parse(raw) : raw;
        } catch {
            return fallback;
        }
    }

    function writeJson(key, value) {
        try {
            GM_setValue(key, JSON.stringify(value));
        } catch {
            // ignore storage errors
        }
    }

    function extractMessageType(raw) {
        if (typeof raw !== "string" || raw.length < 12) return null;
        const head = raw.slice(0, 160);
        const typeIdx = head.indexOf('"type"');
        if (typeIdx >= 0) {
            const m = head.slice(typeIdx + 6, typeIdx + 50).match(/^\s*:\s*"([a-z_]+)"/);
            if (m) return CAPTURE_TYPE_SET.has(m[1]) ? m[1] : null;
        }
        // Huge init_client_data frames can place "type" after large detail maps.
        if (raw.length > 50000) {
            if (raw.includes('"type":"init_client_data"') || raw.includes('"type": "init_client_data"')) {
                return "init_client_data";
            }
            if (raw.includes('"type":"init_character_data"') || raw.includes('"type": "init_character_data"')) {
                return "init_character_data";
            }
        }
        return null;
    }

    function normalizeGuildBuffLevels(source) {
        const out = {};
        if (!source || typeof source !== "object") return out;
        const entries = Array.isArray(source)
            ? source.map((rec) => [rec?.guildBuffHrid ?? rec?.hrid, rec])
            : Object.entries(source);
        for (const [hrid, rec] of entries) {
            if (typeof hrid !== "string" || !hrid.startsWith("/guild_buffs/")) continue;
            const lv = Number(typeof rec === "object" && rec !== null ? (rec.level ?? rec.currentLevel ?? rec.activeLevel) : rec);
            if (Number.isSafeInteger(lv) && lv > 0) {
                out[hrid] = lv;
            }
        }
        return out;
    }

    function extractGuildBuffsFromPayload(msg) {
        if (!msg || typeof msg !== "object") return {};
        const candidates = [
            msg.characterGuildBuffLevelMap,
            msg.characterGuildBuffMap,
            msg.guildBuffLevelMap,
            msg.guildBuffs,
            msg.characterGuildBuffs,
            msg.guild?.characterGuildBuffLevelMap,
            msg.guild?.guildBuffLevelMap,
            msg.guild?.guildBuffs,
            msg.guild?.characterGuildBuffs,
        ];
        const merged = {};
        for (const c of candidates) {
            if (c) Object.assign(merged, normalizeGuildBuffLevels(c));
        }
        return merged;
    }

    function slimHouseRooms(roomMap) {
        const out = {};
        if (!roomMap || typeof roomMap !== "object") return out;
        for (const [k, v] of Object.entries(roomMap)) {
            const hrid = (v && typeof v === "object" && v.houseRoomHrid) || k;
            const lv = Number(v && typeof v === "object" ? v.level : v);
            if (typeof hrid === "string" && hrid.startsWith("/house_rooms/") && Number.isFinite(lv)) {
                out[hrid] = lv;
            }
        }
        return out;
    }

    function slimAchievements(achMap) {
        const out = {};
        if (!achMap || typeof achMap !== "object") return out;
        const list = Array.isArray(achMap) ? achMap : Object.values(achMap);
        for (const a of list) {
            if (a && typeof a.achievementHrid === "string") {
                out[a.achievementHrid] = Boolean(a.isCompleted);
            }
        }
        return out;
    }

    function slimSkills(skills) {
        const out = [];
        if (!Array.isArray(skills)) return out;
        for (const s of skills) {
            if (s && COMBAT_SKILLS.has(s.skillHrid)) {
                out.push({ skillHrid: s.skillHrid, level: s.level });
            }
        }
        return out;
    }

    function normalizeLocationKey(rawKey) {
        if (typeof rawKey !== "string" || !rawKey) return "";
        if (rawKey.startsWith("/item_locations/")) return rawKey;
        if (rawKey.startsWith("/equipment_types/")) return rawKey.replace("/equipment_types/", "/item_locations/");
        return "";
    }

    function slimEquipmentList(items) {
        const out = [];
        if (!items) return out;
        const entries = Array.isArray(items)
            ? items.map((item) => ["", item])
            : Object.entries(items);
        for (const [key, item] of entries) {
            if (!item || !item.itemHrid) continue;
            const loc = item.itemLocationHrid || normalizeLocationKey(key);
            if (!loc || loc.includes("/item_locations/inventory")) continue;
            out.push({
                itemLocationHrid: loc,
                itemHrid: item.itemHrid,
                enhancementLevel: item.enhancementLevel ?? 0,
            });
        }
        return out;
    }

    function sanitizeTalismanEntry(t, fallbackSlot = null) {
        if (!t || typeof t !== "object" || Array.isArray(t)) return null;
        const talismanTypeHrid =
            typeof t.talismanTypeHrid === "string" && t.talismanTypeHrid.startsWith("/talisman_types/")
                ? t.talismanTypeHrid
                : "/talisman_types/combat";
        const slotNum = Number(fallbackSlot != null ? fallbackSlot : t.slotIndex ?? 0);
        const slotIndex = Number.isInteger(slotNum) && slotNum >= 0 && slotNum <= 6 ? slotNum : 0;
        const modifiers = [];
        // Strictly read active modifiers only; ignore unconfirmed reroll pendingModifiers.
        for (const m of Array.isArray(t.modifiers) ? t.modifiers : []) {
            if (!m || typeof m.hrid !== "string" || !m.hrid.startsWith("/talisman_modifiers/")) continue;
            const g = Number(m.grade ?? 1);
            const grade = Number.isFinite(g) ? Math.max(1, Math.min(6, Math.floor(g))) : 1;
            modifiers.push({ hrid: m.hrid, grade });
            if (modifiers.length >= 8) break;
        }
        return {
            ...(t.id != null ? { id: t.id } : {}),
            talismanTypeHrid,
            slotIndex,
            modifiers,
        };
    }

    function readRawTalismanList(obj) {
        if (!obj || typeof obj !== "object") return [];
        const src =
            obj.talismans ??
            obj.slottedTalismans ??
            obj.characterTalismans ??
            obj.characterTalismanMap ??
            obj.characterTalismanDict;
        if (Array.isArray(src)) return src;
        if (src && typeof src === "object") return Object.values(src);
        return [];
    }

    function extractSlottedCombatTalismans(source) {
        const rawList = Array.isArray(source)
            ? source
            : source && typeof source === "object"
            ? Object.values(source)
            : [];
        const combat = rawList
            .map((t) => sanitizeTalismanEntry(t))
            .filter((t) => t && t.talismanTypeHrid === "/talisman_types/combat");
        const hasRawSlotIndex = rawList.some(
            (t) => t && typeof t === "object" && t.slotIndex !== undefined && t.slotIndex !== null
        );
        if (!hasRawSlotIndex) return combat;
        return combat.filter((t) => t.slotIndex >= 1 && t.slotIndex <= 3);
    }

    function slimConsumableSlots(slots) {
        if (!Array.isArray(slots)) return [];
        return slots.map((entry) => (entry && entry.itemHrid ? { itemHrid: entry.itemHrid } : { itemHrid: "" }));
    }

    function slimPartyInfo(partyInfo) {
        if (!partyInfo || !partyInfo.partySlotMap) return null;
        const slotMap = {};
        for (const [k, v] of Object.entries(partyInfo.partySlotMap)) {
            if (v && typeof v === "object") {
                slotMap[k] = {
                    characterID: v.characterID ?? null,
                    name: v.name ?? v.character?.name ?? "",
                };
            }
        }
        return {
            partySlotMap: slotMap,
            party: partyInfo.party
                ? {
                      actionHrid: partyInfo.party.actionHrid || "",
                      difficultyTier: Number(partyInfo.party.difficultyTier ?? 0),
                  }
                : null,
            updatedAt: Date.now(),
        };
    }

    function slimAbilities(list) {
        if (!Array.isArray(list)) return [];
        return list
            .filter((a) => a && a.abilityHrid)
            .map((a) => ({ abilityHrid: a.abilityHrid, level: a.level ?? 1, slotNumber: a.slotNumber }));
    }

    function buildFiveSlotAbilities(rawAbilities) {
        const slots = [
            { abilityHrid: "", level: "1" },
            { abilityHrid: "", level: "1" },
            { abilityHrid: "", level: "1" },
            { abilityHrid: "", level: "1" },
            { abilityHrid: "", level: "1" },
        ];
        if (!Array.isArray(rawAbilities)) return slots;
        let normalIdx = 1;
        for (const ab of rawAbilities) {
            if (!ab || !ab.abilityHrid) continue;
            if (SPECIAL_ABILITIES.has(ab.abilityHrid)) {
                slots[0] = { abilityHrid: ab.abilityHrid, level: ab.level ?? 1 };
            } else if (normalIdx < 5) {
                slots[normalIdx++] = { abilityHrid: ab.abilityHrid, level: ab.level ?? 1 };
            }
        }
        return slots;
    }

    function extractSelfCombatAction(actions) {
        if (!Array.isArray(actions)) return null;
        for (const action of actions) {
            if (action && typeof action.actionHrid === "string" && action.actionHrid.startsWith("/actions/combat/")) {
                return {
                    actionHrid: action.actionHrid,
                    difficultyTier: Number(action.difficultyTier ?? 0),
                };
            }
        }
        return null;
    }

    function skillLevelsFromList(skills) {
        const out = {
            attackLevel: 1,
            magicLevel: 1,
            meleeLevel: 1,
            rangedLevel: 1,
            defenseLevel: 1,
            staminaLevel: 1,
            intelligenceLevel: 1,
        };
        for (const s of skills || []) {
            if (!s?.skillHrid?.startsWith("/skills/")) continue;
            const key = `${s.skillHrid.slice(8)}Level`;
            if (Object.prototype.hasOwnProperty.call(out, key)) {
                out[key] = s.level;
            }
        }
        return out;
    }

    function defaultConsumablesForWeapon(equipment) {
        const main = (equipment || []).find(
            (e) => e.itemLocationHrid === "/item_locations/main_hand" || e.itemLocationHrid === "/item_locations/two_hand"
        );
        const w = String(main?.itemHrid || "");
        if (w.includes("shooter") || w.includes("bow")) {
            return {
                drinks: [
                    { itemHrid: "/items/wisdom_coffee" },
                    { itemHrid: "/items/super_ranged_coffee" },
                    { itemHrid: "/items/critical_coffee" },
                ],
                food: [
                    { itemHrid: "/items/spaceberry_donut" },
                    { itemHrid: "/items/spaceberry_cake" },
                    { itemHrid: "/items/star_fruit_yogurt" },
                ],
            };
        }
        if (w.includes("boomstick") || w.includes("staff") || w.includes("trident")) {
            return {
                drinks: [
                    { itemHrid: "/items/wisdom_coffee" },
                    { itemHrid: "/items/super_magic_coffee" },
                    { itemHrid: "/items/channeling_coffee" },
                ],
                food: [
                    { itemHrid: "/items/spaceberry_cake" },
                    { itemHrid: "/items/star_fruit_gummy" },
                    { itemHrid: "/items/star_fruit_yogurt" },
                ],
            };
        }
        if (w.includes("bulwark")) {
            return {
                drinks: [
                    { itemHrid: "/items/wisdom_coffee" },
                    { itemHrid: "/items/super_defense_coffee" },
                    { itemHrid: "/items/super_stamina_coffee" },
                ],
                food: [
                    { itemHrid: "/items/spaceberry_donut" },
                    { itemHrid: "/items/spaceberry_cake" },
                    { itemHrid: "/items/star_fruit_yogurt" },
                ],
            };
        }
        return {
            drinks: [
                { itemHrid: "/items/wisdom_coffee" },
                { itemHrid: "/items/super_melee_coffee" },
                { itemHrid: "/items/swiftness_coffee" },
            ],
            food: [
                { itemHrid: "/items/spaceberry_donut" },
                { itemHrid: "/items/spaceberry_cake" },
                { itemHrid: "/items/star_fruit_yogurt" },
            ],
        };
    }

    function applyTalismanDelta(existing, msg) {
        const snapshot =
            msg.characterTalismans ??
            msg.slottedTalismans ??
            (msg.characterTalismanMap && typeof msg.characterTalismanMap === "object"
                ? Object.values(msg.characterTalismanMap)
                : msg.characterTalismanDict && typeof msg.characterTalismanDict === "object"
                ? Object.values(msg.characterTalismanDict)
                : null);
        if (Array.isArray(snapshot)) return snapshot.map((t) => sanitizeTalismanEntry(t)).filter(Boolean);
        const base = Array.isArray(existing) ? existing.slice() : [];
        const hasDelta = (Array.isArray(msg.deletedTalismanIds) && msg.deletedTalismanIds.length > 0) ||
            (Array.isArray(msg.endCharacterTalismans) && msg.endCharacterTalismans.length > 0);
        if (!hasDelta) return base;
        const byId = new Map(base.filter(Boolean).map((item) => [item.id ?? item, item]));
        for (const id of msg.deletedTalismanIds || []) byId.delete(id);
        for (const item of msg.endCharacterTalismans || []) {
            const clean = sanitizeTalismanEntry(item);
            if (clean) byId.set(clean.id ?? clean, clean);
        }
        return Array.from(byId.values());
    }

    function slimAbilityLevels(list) {
        const out = {};
        for (const a of list || []) {
            if (!a?.abilityHrid) continue;
            const lv = Number(a.level);
            if (Number.isInteger(lv) && lv >= 1 && lv <= 400) {
                out[a.abilityHrid] = Math.max(out[a.abilityHrid] || 0, lv);
            }
        }
        return out;
    }

    let lastBattleSig = "";

    function saveClientDataSlices(msg) {
        if (!msg || typeof msg !== "object") return false;
        let savedAny = false;
        if (msg.shopItemDetailMap && typeof msg.shopItemDetailMap === "object") {
            const filtered = {};
            for (const [key, item] of Object.entries(msg.shopItemDetailMap)) {
                const costs = Array.isArray(item?.costs) ? item.costs : [];
                if (item?.itemHrid && costs.some((c) => DUNGEON_TOKEN_SET.has(c?.itemHrid))) {
                    filtered[key] = {
                        itemHrid: item.itemHrid,
                        costs: costs.map((c) => ({ itemHrid: c.itemHrid, count: Number(c.count) || 0 })),
                    };
                }
            }
            if (Object.keys(filtered).length > 0) {
                writeJson(KEYS.SHOP_ITEMS, filtered);
                savedAny = true;
            }
        }
        const guildBuffMap = msg.guildBuffDetailMap;
        const guildTokenConversions = msg.itemDetailMap?.["/items/guild_token"]?.guildCreditConversions;
        if (guildBuffMap && typeof guildBuffMap === "object" && Array.isArray(guildTokenConversions) && guildTokenConversions.length > 0) {
            const combatGuildBuffs = [];
            for (const [key, detail] of Object.entries(guildBuffMap)) {
                if (detail?.isCombat === true && detail?.levelCosts) {
                    combatGuildBuffs.push({
                        guildBuffHrid: detail.guildBuffHrid ?? detail.hrid ?? key,
                        shrineHrid: detail.shrineHrid ?? "",
                        isCombat: true,
                        levelCosts: detail.levelCosts,
                    });
                }
            }
            if (combatGuildBuffs.length > 0) {
                const creditSources = [];
                for (const [hrid, itemDetail] of Object.entries(msg.itemDetailMap || {})) {
                    if (hrid === "/items/guild_token") continue;
                    const convs = itemDetail?.guildCreditConversions;
                    if (Array.isArray(convs) && convs.length > 0) {
                        creditSources.push({
                            itemHrid: itemDetail.hrid || hrid,
                            guildCreditConversions: convs.map((c) => ({
                                creditItemHrid: c.creditItemHrid,
                                itemCount: Number(c.itemCount) || 0,
                                creditCount: Number(c.creditCount) || 0,
                            })),
                        });
                    }
                }
                writeJson(KEYS.GUILD_SCORE, {
                    combatGuildBuffs,
                    guildCreditConversions: guildTokenConversions.map((c) => ({
                        creditItemHrid: c.creditItemHrid,
                        guildTokenCount: Number(c.guildTokenCount ?? c.itemCount) || 0,
                        creditCount: Number(c.creditCount) || 0,
                    })),
                    creditSources,
                });
                savedAny = true;
            }
        }
        return savedAny;
    }

    function tryCaptureClientDataFromGameCache() {
        const pageWin = typeof unsafeWindow !== "undefined" ? unsafeWindow : window;
        try {
            const official = pageWin?.localStorageUtil?.getInitClientData?.();
            if (official && typeof official === "object" && saveClientDataSlices(official)) {
                return true;
            }
        } catch {
            // ignore if game helper not ready yet
        }
        try {
            const raw = typeof localStorage !== "undefined" ? localStorage.getItem("initClientData") : null;
            if (raw) {
                let parsed = null;
                try {
                    parsed = JSON.parse(raw);
                } catch {
                    const lz = pageWin?.LZString || (typeof LZString !== "undefined" ? LZString : null);
                    if (lz && typeof lz.decompressFromUTF16 === "function") {
                        const text = lz.decompressFromUTF16(raw);
                        if (text) parsed = JSON.parse(text);
                    }
                }
                if (parsed && typeof parsed === "object" && saveClientDataSlices(parsed)) {
                    return true;
                }
            }
        } catch {
            // ignore parse/storage errors
        }
        return false;
    }

    function tryCaptureTalismansFromReactState() {
        try {
            const selfChar = readJson(KEYS.CHAR, null);
            if (!selfChar?.character || (Array.isArray(selfChar.talismans) && selfChar.talismans.length > 0)) {
                return false;
            }
            const pageDoc = typeof document !== "undefined" ? document : null;
            const root = pageDoc?.getElementById?.("root");
            if (!root) return false;
            const startKey = Object.keys(root).find(
                (k) => k.startsWith("__reactContainer") || k.startsWith("__reactFiber")
            );
            if (!startKey) return false;
            const queue = [root[startKey]];
            const seen = new Set();
            const pick = (obj) => {
                if (!obj || typeof obj !== "object") return null;
                const src = obj.characterTalismanDict ?? obj.characterTalismanMap ?? obj.characterTalismans;
                if (src && typeof src === "object") {
                    const list = Array.isArray(src) ? src : Object.values(src);
                    if (list.length > 0) return list;
                }
                return null;
            };
            for (let i = 0; i < queue.length && seen.size < 2500; i++) {
                const node = queue[i];
                if (!node || seen.has(node)) continue;
                seen.add(node);
                for (const bag of [node.stateNode?.state, node.stateNode?.props, node.memoizedProps, node.memoizedState]) {
                    const hit = pick(bag) || (bag?.memoizedState && pick(bag.memoizedState));
                    if (hit) {
                        const clean = hit.map((t) => sanitizeTalismanEntry(t)).filter(Boolean);
                        if (clean.length > 0) {
                            selfChar.talismans = clean;
                            selfChar.updatedAt = Date.now();
                            writeJson(KEYS.CHAR, selfChar);
                            return true;
                        }
                    }
                }
                if (node.child) queue.push(node.child);
                if (node.sibling) queue.push(node.sibling);
                if (node.current) queue.push(node.current);
                if (node.stateNode?.current) queue.push(node.stateNode.current);
            }
        } catch {
            // read-only best-effort fallback
        }
        return false;
    }

    function handleGameMessage(raw, msgType) {
        let msg;
        try {
            msg = JSON.parse(raw);
        } catch {
            return;
        }
        if (!msg || msg.type !== msgType) return;

        if (msgType === "init_client_data") {
            saveClientDataSlices(msg);
            return;
        }

        if (msgType === "init_character_data" && msg.character) {
            const combatAbilities = Array.isArray(msg.combatUnit?.combatAbilities)
                ? msg.combatUnit.combatAbilities
                : Array.isArray(msg.characterAbilities)
                ? msg.characterAbilities.filter((a) => (a?.slotNumber ?? 0) > 0).sort((a, b) => a.slotNumber - b.slotNumber)
                : [];
            const triggerMap = {
                ...(msg.abilityCombatTriggersMap || {}),
                ...(msg.consumableCombatTriggersMap || {}),
                ...(msg.combatTriggerMap || {}),
            };
            const guildBuffs = extractGuildBuffsFromPayload(msg);
            const slimChar = {
                character: { id: msg.character.id, name: msg.character.name || "Player 1" },
                characterSkills: slimSkills(msg.characterSkills),
                equipment: slimEquipmentList(msg.characterItems),
                abilities: slimAbilities(combatAbilities),
                abilityLevels: {
                    ...slimAbilityLevels(msg.characterAbilities),
                    ...slimAbilityLevels(combatAbilities),
                },
                food: slimConsumableSlots(msg.actionTypeFoodSlotsMap?.["/action_types/combat"]),
                drinks: slimConsumableSlots(msg.actionTypeDrinkSlotsMap?.["/action_types/combat"]),
                triggerMap,
                houseRooms: slimHouseRooms(msg.characterHouseRoomMap),
                achievements: slimAchievements(msg.characterAchievements),
                talismans: readRawTalismanList({
                    characterTalismans: msg.characterTalismans,
                    slottedTalismans: msg.slottedTalismans,
                    characterTalismanMap: msg.characterTalismanMap,
                    characterTalismanDict: msg.characterTalismanDict,
                })
                    .map((t) => sanitizeTalismanEntry(t))
                    .filter(Boolean),
                talismanCombatStats: msg.talismanCombatStats ?? null,
                guildBuffs,
                partyInfo: slimPartyInfo(msg.partyInfo),
                combatAction: extractSelfCombatAction(msg.characterActions),
                labyrinth: msg.labyrinth ?? msg.labyrinthUpgrades ?? null,
                updatedAt: Date.now(),
            };
            writeJson(KEYS.CHAR, slimChar);
            if (Object.keys(guildBuffs).length > 0) {
                writeJson(KEYS.SHRINES, { characterID: msg.character.id, buffs: guildBuffs, updatedAt: Date.now() });
            }
            if (slimChar.partyInfo) {
                writeJson(KEYS.PARTY, slimChar.partyInfo);
            }
            return;
        }

        if (msgType === "party_updated") {
            const rawPartyInfo = msg.partyInfo ?? (msg.partySlotMap ? { partySlotMap: msg.partySlotMap, party: msg.party } : null);
            const slim = slimPartyInfo(rawPartyInfo);
            writeJson(KEYS.PARTY, slim || { partySlotMap: null, party: null, updatedAt: Date.now() });
            return;
        }

        if (msgType === "profile_shared" && msg.profile) {
            const profile = msg.profile;
            const charId = profile.characterSkills?.[0]?.characterID ?? profile.sharableCharacter?.id ?? profile.character?.id;
            if (charId == null) return;
            const name = profile.sharableCharacter?.name ?? profile.character?.name ?? String(charId);
            const triggerMap = {
                ...(profile.abilityCombatTriggersMap || {}),
                ...(profile.consumableCombatTriggersMap || {}),
                ...(profile.combatTriggerMap || {}),
            };
            const slimProfile = {
                characterID: charId,
                characterName: name,
                characterSkills: slimSkills(profile.characterSkills),
                equipment: slimEquipmentList(profile.wearableItemMap),
                abilities: slimAbilities(profile.equippedAbilities),
                abilityLevels: {
                    ...slimAbilityLevels(profile.characterAbilities),
                    ...slimAbilityLevels(profile.equippedAbilities),
                },
                triggerMap,
                houseRooms: slimHouseRooms(profile.characterHouseRoomMap),
                achievements: slimAchievements(profile.characterAchievements),
                guildBuffs: normalizeGuildBuffLevels(profile.guildBuffLevelMap ?? profile.characterGuildBuffLevelMap ?? profile.guildBuffs),
                talismans: readRawTalismanList({
                    slottedTalismans: profile.slottedTalismans,
                    characterTalismans: profile.characterTalismans,
                    characterTalismanMap: profile.characterTalismanMap,
                    characterTalismanDict: profile.characterTalismanDict,
                })
                    .map((t) => sanitizeTalismanEntry(t))
                    .filter(Boolean),
                talismanCombatStats: profile.talismanCombatStats ?? null,
                combatConsumables: Array.isArray(profile.combatConsumables)
                    ? profile.combatConsumables.filter((c) => c?.itemHrid).map((c) => ({ itemHrid: c.itemHrid }))
                    : [],
                food: slimConsumableSlots(profile.actionTypeFoodSlotsMap?.["/action_types/combat"]),
                drinks: slimConsumableSlots(profile.actionTypeDrinkSlotsMap?.["/action_types/combat"]),
                timestamp: Date.now(),
            };
            const map = readJson(KEYS.PROFILES, {});
            map[String(charId)] = slimProfile;
            const entries = Object.entries(map);
            if (entries.length > MAX_SAVED_PROFILES) {
                entries.sort((a, b) => (b[1]?.timestamp || 0) - (a[1]?.timestamp || 0));
                const trimmed = {};
                for (let i = 0; i < MAX_SAVED_PROFILES; i++) {
                    trimmed[entries[i][0]] = entries[i][1];
                }
                writeJson(KEYS.PROFILES, trimmed);
            } else {
                writeJson(KEYS.PROFILES, map);
            }
            return;
        }

        if (msgType === "new_battle" && msg.actionHrid) {
            const rawPlayers = Array.isArray(msg.players)
                ? msg.players
                : (Array.isArray(msg.battle?.players) ? msg.battle.players : []);
            const players = rawPlayers.map((p) => ({
                characterID: p?.character?.id ?? p?.characterID ?? null,
                name: p?.character?.name ?? p?.name ?? "",
                combatConsumables: Array.isArray(p?.combatConsumables)
                    ? p.combatConsumables.filter((c) => c?.itemHrid).map((c) => ({ itemHrid: c.itemHrid }))
                    : [],
            }));
            const isZoneDungeon = Boolean(msg.isDungeon || msg.battle?.dungeonInfo || DUNGEON_ZONES.has(msg.actionHrid));
            const difficultyTier = Number(msg.difficultyTier ?? 0);
            const sig = `${msg.actionHrid}|${difficultyTier}|${isZoneDungeon ? 1 : 0}|${players
                .map((p) => `${p.characterID ?? p.name}:${p.combatConsumables.map((c) => c.itemHrid).join(",")}`)
                .join(";")}`;
            if (sig === lastBattleSig) return;
            lastBattleSig = sig;
            writeJson(KEYS.BATTLE, {
                zone: msg.actionHrid,
                difficultyTier,
                isZoneDungeon,
                players,
                updatedAt: Date.now(),
            });
            return;
        }

        if (msgType === "guild_updated" || msgType === "guild_buffs_updated") {
            const buffs = extractGuildBuffsFromPayload(msg);
            if (Object.keys(buffs).length === 0) return;
            const prev = readJson(KEYS.SHRINES, {});
            const selfChar = readJson(KEYS.CHAR, null);
            writeJson(KEYS.SHRINES, {
                characterID: selfChar?.character?.id ?? prev?.characterID ?? null,
                buffs: { ...(prev?.buffs || {}), ...buffs },
                updatedAt: Date.now(),
            });
            return;
        }

        if (msgType === "talismans_updated") {
            const selfChar = readJson(KEYS.CHAR, null);
            if (!selfChar?.character) return;
            selfChar.talismans = applyTalismanDelta(selfChar.talismans, msg);
            if (Object.prototype.hasOwnProperty.call(msg, "talismanCombatStats")) {
                selfChar.talismanCombatStats = msg.talismanCombatStats;
            }
            selfChar.updatedAt = Date.now();
            writeJson(KEYS.CHAR, selfChar);
        }
    }

    function installWebSocketHook() {
        const proto =
            (typeof unsafeWindow !== "undefined" && unsafeWindow?.MessageEvent?.prototype) ||
            window?.MessageEvent?.prototype ||
            (typeof MessageEvent !== "undefined" ? MessageEvent.prototype : null);
        const desc = Object.getOwnPropertyDescriptor(proto || {}, "data");
        if (!desc || typeof desc.get !== "function" || desc.configurable === false) return false;
        const origGet = desc.get;
        const seen = new WeakSet();
        Object.defineProperty(proto, "data", {
            ...desc,
            get() {
                const value = origGet.call(this);
                try {
                    if (typeof value === "string" && !seen.has(this)) {
                        const target = this.currentTarget;
                        const url = target && typeof target.url === "string" ? target.url : "";
                        if (url && GAME_SOCKET_HOSTS.some((h) => url.includes(h))) {
                            seen.add(this);
                            const msgType = extractMessageType(value);
                            if (msgType) {
                                const rawCopy = value;
                                setTimeout(() => handleGameMessage(rawCopy, msgType), 0);
                            }
                        }
                    }
                } catch {
                    // read-only, never interfere with game frames
                }
                return value;
            },
        });
        return true;
    }

    if (isGameHost) {
        installWebSocketHook();
        // MWI caches initClientData in localStorage/localStorageUtil and does not resend it on normal refreshes.
        let attempts = 0;
        let talismanFallbackChecked = false;
        const pollClientData = () => {
            if (!talismanFallbackChecked && tryCaptureTalismansFromReactState()) {
                talismanFallbackChecked = true;
            }
            if (tryCaptureClientDataFromGameCache()) return;
            if (++attempts < 10) setTimeout(pollClientData, 1000);
        };
        if (!tryCaptureClientDataFromGameCache()) {
            if (document.readyState === "loading") {
                document.addEventListener("DOMContentLoaded", pollClientData, { once: true });
            } else {
                setTimeout(pollClientData, 500);
            }
        } else {
            setTimeout(tryCaptureTalismansFromReactState, 1500);
        }
        return;
    }

    function splitCombatConsumables(list) {
        const food = [];
        const drinks = [];
        if (!Array.isArray(list)) return { food, drinks };
        for (const c of list) {
            const hrid = c?.itemHrid;
            if (!hrid) continue;
            if (hrid.includes("coffee") || hrid.endsWith("_tea")) drinks.push({ itemHrid: hrid });
            else food.push({ itemHrid: hrid });
        }
        return { food, drinks };
    }

    // ---- Simulator side helpers (also compatible with MWITools GM storage keys) ----
    function buildSelfExport(charData, shrineCache, mwitoolsShrines, selfBattlePlayer = null, battleUpdatedAt = 0) {
        const selfId = charData.character?.id;
        let guildBuffs = {};
        if (shrineCache?.buffs && (shrineCache.characterID == null || String(shrineCache.characterID) === String(selfId))) {
            guildBuffs = { ...guildBuffs, ...normalizeGuildBuffLevels(shrineCache.buffs) };
        }
        if (charData.guildBuffs) {
            guildBuffs = { ...guildBuffs, ...normalizeGuildBuffLevels(charData.guildBuffs) };
        }
        if (mwitoolsShrines?.buffs && String(mwitoolsShrines.characterId) === String(selfId)) {
            guildBuffs = { ...normalizeGuildBuffLevels(mwitoolsShrines.buffs), ...guildBuffs };
        } else if (mwitoolsShrines?.guildBuffs) {
            guildBuffs = { ...normalizeGuildBuffLevels(mwitoolsShrines.guildBuffs), ...guildBuffs };
        }
        const equipment = charData.equipment || slimEquipmentList(charData.characterItems);
        const abilities = charData.abilities
            ? buildFiveSlotAbilities(charData.abilities)
            : buildFiveSlotAbilities(
                  Array.isArray(charData.combatUnit?.combatAbilities)
                      ? charData.combatUnit.combatAbilities
                      : (charData.characterAbilities || []).filter((a) => (a?.slotNumber ?? 0) > 0).sort((a, b) => a.slotNumber - b.slotNumber)
              );
        let food = charData.food || slimConsumableSlots(charData.actionTypeFoodSlotsMap?.["/action_types/combat"]);
        let drinks = charData.drinks || slimConsumableSlots(charData.actionTypeDrinkSlotsMap?.["/action_types/combat"]);
        if (
            Array.isArray(selfBattlePlayer?.combatConsumables) &&
            selfBattlePlayer.combatConsumables.length > 0 &&
            (Number(battleUpdatedAt) || 0) > (Number(charData.updatedAt) || 0)
        ) {
            const live = splitCombatConsumables(selfBattlePlayer.combatConsumables);
            food = live.food;
            drinks = live.drinks;
        }
        const triggerMap = charData.triggerMap || {
            ...(charData.abilityCombatTriggersMap || {}),
            ...(charData.consumableCombatTriggersMap || {}),
            ...(charData.combatTriggerMap || {}),
        };
        const mergedAbilityLevels = {
            ...slimAbilityLevels(charData.characterAbilities),
            ...(charData.abilityLevels && typeof charData.abilityLevels === "object" ? charData.abilityLevels : {}),
            ...slimAbilityLevels(abilities),
        };
        const out = {
            ...(charData.character?.id != null ? { characterId: String(charData.character.id) } : {}),
            characterName: charData.character?.name || "Player 1",
            player: {
                ...skillLevelsFromList(charData.characterSkills),
                equipment,
            },
            abilities,
            abilityLevels: mergedAbilityLevels,
            learnedAbilityLevels: { ...mergedAbilityLevels },
            houseRooms: charData.houseRooms || slimHouseRooms(charData.characterHouseRoomMap),
            achievements: charData.achievements || slimAchievements(charData.characterAchievements),
            food: { "/action_types/combat": food },
            drinks: { "/action_types/combat": drinks },
            triggerMap,
            talismans: extractSlottedCombatTalismans(readRawTalismanList(charData)),
            guildCombatBuffLevels: guildBuffs,
            guildBuffs,
        };
        if (charData.talismanCombatStats) out.talismanCombatStats = charData.talismanCombatStats;
        if (charData.labyrinth) out.labyrinth = charData.labyrinth;
        return out;
    }

    function buildTeammateExport(profile, battlePlayer) {
        const p = profile.profile || profile;
        const equipment = profile.equipment || slimEquipmentList(p.wearableItemMap);
        const abilities = buildFiveSlotAbilities(profile.abilities || p.equippedAbilities);
        let food = [];
        let drinks = [];
        const profileFood = Array.isArray(profile.food) ? profile.food : slimConsumableSlots(p.actionTypeFoodSlotsMap?.["/action_types/combat"]);
        const profileDrinks = Array.isArray(profile.drinks) ? profile.drinks : slimConsumableSlots(p.actionTypeDrinkSlotsMap?.["/action_types/combat"]);
        const profileConsumables =
            Array.isArray(profile.combatConsumables) && profile.combatConsumables.length > 0
                ? profile.combatConsumables
                : (Array.isArray(p.combatConsumables) && p.combatConsumables.length > 0 ? p.combatConsumables : []);
        if (Array.isArray(battlePlayer?.combatConsumables) && battlePlayer.combatConsumables.length > 0) {
            const split = splitCombatConsumables(battlePlayer.combatConsumables);
            food = split.food;
            drinks = split.drinks;
        } else if (profileConsumables.length > 0) {
            const split = splitCombatConsumables(profileConsumables);
            food = split.food;
            drinks = split.drinks;
        } else if (profileFood.some((f) => f?.itemHrid) || profileDrinks.some((d) => d?.itemHrid)) {
            food = profileFood;
            drinks = profileDrinks;
        } else {
            const defaults = defaultConsumablesForWeapon(equipment);
            food = defaults.food;
            drinks = defaults.drinks;
        }
        const triggerMap = profile.triggerMap || {
            ...(p.abilityCombatTriggersMap || {}),
            ...(p.consumableCombatTriggersMap || {}),
            ...(p.combatTriggerMap || {}),
        };
        const guildBuffs = normalizeGuildBuffLevels(profile.guildBuffs || p.guildBuffLevelMap || p.characterGuildBuffLevelMap);
        const mateId = profile.characterID ?? p.characterSkills?.[0]?.characterID ?? p.sharableCharacter?.id ?? p.character?.id;
        const mateAbilityLevels = {
            ...slimAbilityLevels(p.characterAbilities),
            ...(profile.abilityLevels && typeof profile.abilityLevels === "object" ? profile.abilityLevels : {}),
            ...slimAbilityLevels(abilities),
        };
        const out = {
            ...(mateId != null ? { characterId: String(mateId) } : {}),
            characterName: profile.characterName || p.sharableCharacter?.name || p.character?.name || "Teammate",
            player: {
                ...skillLevelsFromList(profile.characterSkills || p.characterSkills),
                equipment,
            },
            abilities,
            abilityLevels: mateAbilityLevels,
            learnedAbilityLevels: { ...mateAbilityLevels },
            houseRooms: profile.houseRooms || slimHouseRooms(p.characterHouseRoomMap),
            achievements: profile.achievements || slimAchievements(p.characterAchievements),
            food: { "/action_types/combat": food },
            drinks: { "/action_types/combat": drinks },
            triggerMap,
            talismans: extractSlottedCombatTalismans(
                readRawTalismanList(profile).length > 0 ? readRawTalismanList(profile) : readRawTalismanList(p)
            ),
            guildCombatBuffLevels: guildBuffs,
            guildBuffs,
        };
        if (profile.talismanCombatStats || p.talismanCombatStats) {
            out.talismanCombatStats = profile.talismanCombatStats || p.talismanCombatStats;
        }
        return out;
    }

    function loadProfileLookup() {
        const byId = new Map();
        const byName = new Map();
        const add = (rec) => {
            if (!rec) return;
            const p = rec.profile || rec;
            const id = rec.characterID ?? p.characterSkills?.[0]?.characterID ?? p.sharableCharacter?.id ?? p.character?.id;
            const name = rec.characterName ?? p.sharableCharacter?.name ?? p.character?.name ?? "";
            if (id != null && !byId.has(String(id))) byId.set(String(id), rec);
            if (name && !byName.has(name)) byName.set(name, rec);
        };
        // Prefer our slim v2 profiles first, then fall back to MWITools profile_export_list
        const v2Map = readJson(KEYS.PROFILES, {});
        if (v2Map && typeof v2Map === "object") {
            const list = Object.values(v2Map).sort((a, b) => (b?.timestamp || 0) - (a?.timestamp || 0));
            for (const rec of list) add(rec);
        }
        const mwitoolsProfiles = readJson("profile_export_list", []);
        if (Array.isArray(mwitoolsProfiles)) {
            for (const rec of mwitoolsProfiles) add(rec);
        }
        return { byId, byName };
    }

    function buildPayload() {
        const charData = readJson(KEYS.CHAR, null) || readJson("init_character_data", null);
        if (!charData?.character) return null;

        const partyCache = readJson(KEYS.PARTY, null);
        const shrineCache = readJson(KEYS.SHRINES, null);
        const mwitoolsShrines = readJson("MWITools_simulator_guild_buffs_v1", null);
        const battle = readJson(KEYS.BATTLE, null);
        const profiles = loadProfileLookup();

        const selfId = charData.character.id;
        const selfName = charData.character.name || "Player 1";
        const battlePlayersList = Array.isArray(battle?.players) ? battle.players : [];
        const selfBattlePlayer =
            battlePlayersList.find((bp) => bp?.characterID != null && String(bp.characterID) === String(selfId)) ||
            battlePlayersList.find((bp) => bp?.name === selfName) ||
            null;
        const selfExport = buildSelfExport(charData, shrineCache, mwitoolsShrines, selfBattlePlayer, battle?.updatedAt || 0);

        const activeParty =
            partyCache && (partyCache.updatedAt || 0) >= (charData.updatedAt || 0)
                ? (partyCache.partySlotMap ? partyCache : null)
                : (charData.partyInfo?.partySlotMap ? charData.partyInfo : null);

        const exportObj = {
            1: BLANK_PLAYER_JSON,
            2: BLANK_PLAYER_JSON,
            3: BLANK_PLAYER_JSON,
            4: BLANK_PLAYER_JSON,
            5: BLANK_PLAYER_JSON,
        };
        const playerIDs = ["Player 1", "Player 2", "Player 3", "Player 4", "Player 5"];
        const importedPlayerPositions = [false, false, false, false, false];
        const missingTeammates = [];

        let zone = battle?.zone || "";
        let difficultyTier = Number(battle?.difficultyTier ?? 0);
        let isZoneDungeon = Boolean(battle?.isZoneDungeon || DUNGEON_ZONES.has(zone));
        let isParty = false;

        if (activeParty?.partySlotMap) {
            const slotEntries = Object.entries(activeParty.partySlotMap).sort((a, b) => Number(a[0]) - Number(b[0]));
            const battlePlayers = Array.isArray(battle?.players) ? battle.players : [];
            isParty = true;
            let slotIdx = 1;
            for (const [, member] of slotEntries) {
                if (slotIdx > 5) break;
                const charId = member?.characterID;
                if (charId != null && charId !== "") {
                    if (String(charId) === String(selfId)) {
                        exportObj[slotIdx] = JSON.stringify(selfExport);
                        playerIDs[slotIdx - 1] = selfName;
                        importedPlayerPositions[slotIdx - 1] = true;
                    } else {
                        const battlePlayer =
                            battlePlayers.find((bp) => bp?.characterID != null && String(bp.characterID) === String(charId)) ||
                            (member?.name ? battlePlayers.find((bp) => bp?.name === member.name) : null) ||
                            null;
                        const found =
                            profiles.byId.get(String(charId)) ||
                            (member?.name ? profiles.byName.get(member.name) : null) ||
                            (battlePlayer?.name ? profiles.byName.get(battlePlayer.name) : null) ||
                            null;
                        if (found) {
                            const mateExport = buildTeammateExport(found, battlePlayer);
                            exportObj[slotIdx] = JSON.stringify(mateExport);
                            playerIDs[slotIdx - 1] = mateExport.characterName;
                            importedPlayerPositions[slotIdx - 1] = true;
                        } else {
                            const displayName = battlePlayer?.name || member?.name || String(charId);
                            playerIDs[slotIdx - 1] = "需点开资料";
                            importedPlayerPositions[slotIdx - 1] = false;
                            missingTeammates.push({ slot: slotIdx, characterID: charId, name: displayName });
                        }
                    }
                }
                slotIdx++;
            }
            if (activeParty.party?.actionHrid) {
                zone = activeParty.party.actionHrid;
                difficultyTier = Number(activeParty.party.difficultyTier ?? 0);
                isZoneDungeon = DUNGEON_ZONES.has(zone) || Boolean(battle?.zone === zone && battle?.isZoneDungeon);
            }
        } else {
            exportObj[1] = JSON.stringify(selfExport);
            playerIDs[0] = selfName;
            importedPlayerPositions[0] = true;
            if (!zone && charData.combatAction?.actionHrid) {
                zone = charData.combatAction.actionHrid;
                difficultyTier = Number(charData.combatAction.difficultyTier ?? 0);
                isZoneDungeon = DUNGEON_ZONES.has(zone);
            } else if (!zone && Array.isArray(charData.characterActions)) {
                const act = extractSelfCombatAction(charData.characterActions);
                if (act) {
                    zone = act.actionHrid;
                    difficultyTier = act.difficultyTier;
                    isZoneDungeon = DUNGEON_ZONES.has(zone);
                }
            }
        }

        return {
            exportObj,
            playerIDs,
            importedPlayerPositions,
            zone: zone || "",
            difficultyTier,
            isZoneDungeon,
            isParty,
            missingTeammates,
            shopItemDetailMap: readJson(KEYS.SHOP_ITEMS, null),
            guildScoreData: readJson(KEYS.GUILD_SCORE, null),
            simulationTime: 24,
        };
    }

    const BRIDGE_VERSION = "2.1.7";
    const BRIDGE_EVENTS = {
        READY: "mwi-sim-bridge-ready",
        PING: "mwi-sim-bridge-ping",
        PONG: "mwi-sim-bridge-pong",
        REQUEST: "mwi-sim-bridge-request",
        RESPONSE: "mwi-sim-bridge-response",
    };
    let bridgeListenersInstalled = false;

    function dispatchBridgeEvent(target, name, detail) {
        const Ctor = (target && typeof target.CustomEvent === "function" && target.CustomEvent) || CustomEvent;
        const init = detail === undefined ? undefined : { detail };
        try {
            if (target && typeof target.dispatchEvent === "function") {
                target.dispatchEvent(new Ctor(name, init));
            }
        } catch {
            // ignore cross-realm dispatch errors
        }
    }

    function installBridgeEventChannel() {
        if (bridgeListenersInstalled || typeof document.addEventListener !== "function") return;
        bridgeListenersInstalled = true;
        document.addEventListener(BRIDGE_EVENTS.PING, () => {
            dispatchBridgeEvent(document, BRIDGE_EVENTS.PONG, JSON.stringify({ version: BRIDGE_VERSION }));
        });
        document.addEventListener(BRIDGE_EVENTS.REQUEST, (event) => {
            let requestId = "";
            try {
                const parsed = typeof event?.detail === "string" ? JSON.parse(event.detail) : event?.detail;
                requestId = parsed?.requestId ? String(parsed.requestId) : "";
            } catch {
                requestId = "";
            }
            let message;
            try {
                message = { requestId, payload: buildPayload() };
            } catch (err) {
                message = { requestId, error: String(err?.message || err) };
            }
            dispatchBridgeEvent(document, BRIDGE_EVENTS.RESPONSE, JSON.stringify(message));
        });
    }

    function attachSimulatorBridge() {
        const isSimPage = Boolean(
            document.getElementById("buttonMwitoolsImport") || document.getElementById("inputSetGroupCombatAll")
        );
        if (!isSimPage) return false;
        try {
            document.documentElement?.setAttribute?.("data-mwi-sim-bridge-version", BRIDGE_VERSION);
        } catch {
            // ignore DOM attribute errors
        }
        installBridgeEventChannel();
        const target = typeof unsafeWindow !== "undefined" ? unsafeWindow : window;
        try {
            target.__MWI_SIM_BRIDGE__ = {
                version: BRIDGE_VERSION,
                getPayload: () => buildPayload(),
            };
        } catch {
            // document CustomEvent channel remains active even if unsafeWindow is restricted
        }
        dispatchBridgeEvent(document, BRIDGE_EVENTS.READY, JSON.stringify({ version: BRIDGE_VERSION }));
        dispatchBridgeEvent(target, BRIDGE_EVENTS.READY);
        if (target !== window) {
            dispatchBridgeEvent(window, BRIDGE_EVENTS.READY);
        }
        return true;
    }

    if (!attachSimulatorBridge()) {
        if (document.readyState === "loading") {
            document.addEventListener("DOMContentLoaded", attachSimulatorBridge, { once: true });
            window.addEventListener("load", attachSimulatorBridge, { once: true });
        } else {
            setTimeout(attachSimulatorBridge, 200);
        }
    }
})();
