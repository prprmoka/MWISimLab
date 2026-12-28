// Per-instance NativeBridge adapter that pins an exact absolute exe path
// and verifies its SHA256 before starting the child process.

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { NativeBridge } = require("../../scripts/native-bridge.cjs");

export function sha256File(filePath) {
    return crypto.createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
}

export class PinnedNativeBridge extends NativeBridge {
    constructor({ root, exePath, expectedSha256, threads }) {
        super({ root, threads });
        const resolved = path.resolve(exePath);
        if (!fs.existsSync(resolved)) {
            throw new Error(`Pinned native exe not found: ${resolved}`);
        }
        const actualSha = sha256File(resolved);
        if (expectedSha256 && actualSha.toLowerCase() !== expectedSha256.toLowerCase()) {
            throw new Error(`Native exe SHA256 mismatch for ${resolved}: expected=${expectedSha256} actual=${actualSha}`);
        }
        this._pinnedExePath = resolved;
        this.exeSha256 = actualSha;
    }

    binaryPath() {
        return this._pinnedExePath;
    }
}
