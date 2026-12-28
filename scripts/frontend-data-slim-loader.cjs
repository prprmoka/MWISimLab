// Strip JSON fields that are never read by browser UI or JS fallback simulation.
// Source JSON files under src/combatsimulator/data remain untouched for Rust/WASM/tests.
module.exports = function frontendDataSlimLoader(source) {
    const parsed = JSON.parse(source);
    if (this.resourcePath.endsWith("itemDetailMap.json")) {
        for (const item of Object.values(parsed)) {
            if (!item || typeof item !== "object") continue;
            delete item.description;
            delete item.guildCreditConversions;
            if (item.alchemyDetail) {
                const baseItemHrid = item.alchemyDetail?.unrefineDetail?.baseItemHrid;
                if (baseItemHrid) {
                    item.alchemyDetail = { unrefineDetail: { baseItemHrid } };
                } else {
                    delete item.alchemyDetail;
                }
            }
        }
        return JSON.stringify(parsed);
    }
    if (this.resourcePath.endsWith("actionDetailMap.json")) {
        for (const action of Object.values(parsed)) {
            if (!action || typeof action !== "object") continue;
            delete action.essenceDropTable;
            delete action.experienceGain;
            delete action.function;
            delete action.rareDropTable;
        }
        return JSON.stringify(parsed);
    }
    return source;
};
