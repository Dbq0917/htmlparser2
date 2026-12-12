import fs from "node:fs";
import crypto from "node:crypto";
import { DetailRecordIndex } from "../dist/index.js";
import {
    RECORD_COUNT,
    recordId,
    recordRemark,
} from "./lib/fixture.mjs";

const [file, chunkSizeText, expectedDigest] = process.argv.slice(2);
const chunkSize = Number(chunkSizeText);

function highWaterMarkMB() {
    const status = fs.readFileSync("/proc/self/status", "utf8");
    const match = /VmHWM:\s+(\d+)\s+kB/.exec(status);
    return Number(match?.[1] ?? 0) / 1024;
}

const wallStarted = performance.now();
const cpuStarted = process.cpuUsage();
const index = new DetailRecordIndex();
const stream = fs.createReadStream(file, { highWaterMark: chunkSize });
for await (const chunk of stream) {
    index.write(chunk);
}
const result = index.end();
const elapsedMs = performance.now() - wallStarted;
const cpuUsage = process.cpuUsage(cpuStarted);
const cpuMs = (cpuUsage.user + cpuUsage.system) / 1000;

let mismatches = 0;
const hash = crypto.createHash("sha256");
for (let offset = 0; offset < result.count; offset++) {
    const record = result.records[offset];
    const expectedId = recordId(offset + 1);
    const expectedRemark = recordRemark(offset + 1);
    if (record.id !== expectedId || record.remark !== expectedRemark) {
        mismatches++;
    }
    hash.update(JSON.stringify([record.id, record.remark]));
}
const digest = hash.digest("hex");

const sampleIds = ["R1", "R123456", `R${RECORD_COUNT}`];
const isLocateOk = sampleIds.every((id) => {
    const located = index.locate(id);
    const recordNumber = Number(id.slice(1));
    return (
        located.outerHTML.startsWith(
            `<tr class="record" data-id="${id}"`,
        ) &&
        located.outerHTML.endsWith("</tr>") &&
        located.outerHTML.includes(recordRemark(recordNumber)) &&
        located.styles.length === 1 &&
        located.styles[0].includes(".detail-page")
    );
});

const report = {
    chunkSize,
    elapsedMs: Number(elapsedMs.toFixed(1)),
    cpuMs: Number(cpuMs.toFixed(1)),
    count: result.count,
    mismatches,
    replacements: result.replacementCount,
    digest,
    digestMatches: digest === expectedDigest,
    locateOk: isLocateOk,
    highWaterMarkMB: Number(highWaterMarkMB().toFixed(1)),
    rssMB: Number((process.memoryUsage().rss / 1_048_576).toFixed(1)),
};

console.log(JSON.stringify(report));

if (
    report.count !== RECORD_COUNT ||
    report.mismatches !== 0 ||
    report.replacements !== 0 ||
    !report.digestMatches ||
    !report.locateOk
) {
    process.exitCode = 1;
}
