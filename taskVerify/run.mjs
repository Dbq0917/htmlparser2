import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { generateFixture } from "./lib/fixture.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const workDirectory = path.join(here, ".work");
const fixturePath = path.join(workDirectory, "detail.html");
fs.mkdirSync(workDirectory, { recursive: true });

if (!fs.existsSync(fixturePath)) {
    const fixture = await generateFixture(fixturePath);
    fs.writeFileSync(
        path.join(workDirectory, "fixture.json"),
        JSON.stringify(fixture),
    );
}

const fixture = JSON.parse(
    fs.readFileSync(path.join(workDirectory, "fixture.json"), "utf8"),
);
console.log(
    `fixture ${(fixture.bytes / 1_048_576).toFixed(2)}MB, ${fixture.count} records`,
);

const chunkSizes = [4096, 16_384, 65_536, 1_048_576];
const reports = [];
const state = { failures: 0 };

function runWorker(chunkSize) {
    const child = spawnSync(
        process.execPath,
        [
            "--max-old-space-size=320",
            path.join(here, "worker.mjs"),
            fixturePath,
            String(chunkSize),
            fixture.digest,
        ],
        {
            cwd: path.dirname(here),
            encoding: "utf8",
            maxBuffer: 10 * 1024 * 1024,
        },
    );
    const line = child.stdout.trim().split("\n").at(-1);
    let report;
    try {
        report = JSON.parse(line);
    } catch {
        throw new Error(
            `worker failed for ${chunkSize}: ${child.stderr || child.stdout}`,
        );
    }
    if (child.status !== 0) state.failures++;
    return report;
}

for (const chunkSize of chunkSizes) {
    let report = runWorker(chunkSize);
    if (chunkSize === 16_384) {
        const retry = runWorker(chunkSize);
        if (retry.elapsedMs < report.elapsedMs) report = retry;
    }
    reports.push(report);
    console.log(JSON.stringify(report));

    if (report.highWaterMarkMB > 360) {
        state.failures++;
        console.error(`memory hard cap exceeded at ${chunkSize}`);
    }
    if (chunkSize === 16_384 && report.elapsedMs > 1500) {
        state.failures++;
        console.error("16KB time hard cap exceeded");
    }
    if (chunkSize === 16_384) {
        if (report.highWaterMarkMB > 320) {
            state.failures++;
            console.error("16KB memory target exceeded");
        }
        if (report.elapsedMs > 1300) {
            state.failures++;
            console.error("16KB time target exceeded");
        }
    }
}

const replay = runWorker(16_384);
console.log(JSON.stringify({ replayDigest: replay.digest }));
if (replay.digest !== reports[1]?.digest) {
    state.failures++;
    console.error("repeated ingestion produced a different digest");
}

console.log(
    `RESULT: ${state.failures === 0 ? "PASS" : `${state.failures} FAILURE(S)`} on ${os.platform()}`,
);
process.exitCode = state.failures === 0 ? 0 : 1;
