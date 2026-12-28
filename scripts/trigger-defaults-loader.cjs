// Only combatEngineInput imports this projection. Other issuers need full definitions.
module.exports = function triggerDefaultsLoader(source) {
    const items = this.resourcePath.endsWith('itemDetailMap.json');
    const out = Object.create(null);
    for (const [hrid, definition] of Object.entries(JSON.parse(source))) {
        const defaults = (items ? definition.consumableDetail : definition)?.defaultCombatTriggers;
        if (defaults == null) continue;
        const entry = { defaultCombatTriggers: defaults };
        out[hrid] = items ? { consumableDetail: entry } : entry;
    }
    return JSON.stringify(out);
};
