import fs from "node:fs";
import crypto from "node:crypto";

/** Number of records in the fixed acceptance fixture. */
export const RECORD_COUNT = 239_424;

const cities = ["北京", "上海", "广州", "深圳", "杭州", "成都", "武汉", "西安"];
const phrases = [
    "货物完好",
    "汉字边界",
    "备注核对",
    "物流正常",
    "客户确认",
    "发票齐全",
];

/**
 * Returns the stable ID for a one-based record number.
 * @param index One-based record number.
 */
export function recordId(index) {
    return `R${index}`;
}

/**
 * Returns the expected remark text for a one-based record number.
 * @param index One-based record number.
 */
export function recordRemark(index) {
    return `${cities[index % cities.length]}${phrases[index % phrases.length]}备注第${index}笔，核对无误。`;
}

const head = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>流水详情</title><style id="detail-styles">.detail-page{max-width:1180px;margin:auto;padding:16px;background:#fff;color:#1f2937;font:14px/1.6 system-ui,sans-serif}.detail-table{width:100%;border-collapse:collapse;table-layout:fixed}.detail-table th,.detail-table td{border-bottom:1px solid #d8dee9;padding:8px 10px;vertical-align:top}.detail-table thead th{background:#f8fafc;text-align:left}.col-id{width:110px}.record{cursor:pointer}.record.active{background:#eff6ff;outline:2px solid #2563eb;outline-offset:-2px}.remark{word-break:break-word}@media(max-width:420px){.detail-page{padding:8px}.col-id{width:76px}.detail-table td{padding:6px}}</style></head><body><div id="detail-page" class="detail-page"><h1>流水详情</h1><table id="detail-table" class="detail-table"><thead><tr><th class="col-id">单号</th><th>备注栏</th></tr></thead><tbody id="record-list">`;
const tail = `</tbody></table></div></body></html>`;

/**
 * Writes the acceptance fixture and returns its size and record digest.
 * @param path Output file path.
 */
export async function generateFixture(path) {
    const output = fs.createWriteStream(path);
    const hash = crypto.createHash("sha256");
    output.write(head);
    for (let index = 1; index <= RECORD_COUNT; index++) {
        const id = recordId(index);
        const remark = recordRemark(index);
        hash.update(JSON.stringify([id, remark]));
        output.write(
            `<tr class="record" data-id="${id}" data-seq="${index}"><td class="id">${id}</td><td class="remark" data-field="remark">${remark}</td></tr>\n`,
        );
    }
    await new Promise((resolve, reject) => {
        output.end(tail, resolve);
        output.on("error", reject);
    });
    const stat = fs.statSync(path);
    return {
        bytes: stat.size,
        count: RECORD_COUNT,
        digest: hash.digest("hex"),
    };
}
