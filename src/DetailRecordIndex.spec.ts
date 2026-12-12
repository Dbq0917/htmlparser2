import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { DetailRecordIndex } from "./DetailRecordIndex.js";

const document = `<!doctype html>
<html lang="zh-CN">
    <head>
        <style id="detail-styles">
            .record { color: #1f2329; }
            .remark { word-break: break-word; }
            @media (max-width: 420px) { .record { padding: 8px; } }
        </style>
    </head>
    <body>
        <main class="detail-page">
            <table class="detail-table">
                <tbody id="record-list">
                    <tr class="record" data-id="r-1">
                        <td class="id">r-1</td>
                        <td class="remark" data-field="remark">第一笔 &amp; 中文边界</td>
                    </tr>
                    <tr class="record" data-id="r-2">
                        <td class="id">r-2</td>
                        <td class="remark">第二笔，<b>汉字</b>中间不断开</td>
                    </tr>
                </tbody>
            </table>
        </main>
    </body>
</html>`;

const expectedRemarks = ["第一笔 & 中文边界", "第二笔，汉字中间不断开"];

function parseString(): DetailRecordIndex {
    const index = new DetailRecordIndex();
    index.write(document);
    index.end();
    return index;
}

function parseByteChunks(chunkSize: number): DetailRecordIndex {
    const index = new DetailRecordIndex();
    const bytes = Buffer.from(document, "utf8");
    for (let start = 0; start < bytes.length; start += chunkSize) {
        index.write(
            bytes.subarray(start, Math.min(start + chunkSize, bytes.length)),
        );
    }
    index.end();
    return index;
}

function getDigest(index: DetailRecordIndex): string {
    const hash = createHash("sha256");
    for (const record of index.getRecords()) {
        hash.update(JSON.stringify([record.id, record.remark]));
    }
    return hash.digest("hex");
}

describe("DetailRecordIndex", () => {
    it("indexes records, decoded remarks, ranges, and styles", () => {
        const index = parseString();

        expect(index.count).toBe(2);
        expect(index.getReplacementCount()).toBe(0);
        expect(index.getRecords().map((record) => record.id)).toEqual([
            "r-1",
            "r-2",
        ]);
        expect(
            index.getRecords().map((record) => record.fields["remark"]),
        ).toEqual(expectedRemarks);
        expect(index.getStyleRanges()).toHaveLength(1);

        const first = index.getRecord("r-1");
        if (!first) throw new Error("Expected record r-1");
        expect(document.slice(first.startIndex, first.endIndex + 1)).toBe(
            index.getRecordHTML("r-1"),
        );
        expect(index.getRecordHTML("r-2")).toContain(
            '<td class="remark">第二笔，<b>汉字</b>中间不断开</td>',
        );

        const located = index.locate("r-2");
        expect(
            located.outerHTML.startsWith('<tr class="record" data-id="r-2"'),
        ).toBe(true);
        expect(located.outerHTML.endsWith("</tr>")).toBe(true);
        expect(located.styles.join("\n")).toContain(".remark");
        expect(located.styles.join("\n")).toContain("@media");
    });

    it.each([1, 2, 3, 4, 7, 16, 64, 4096])(
        "returns identical locators for %s-byte chunks",
        (chunkSize) => {
            const whole = parseString();
            const chunked = parseByteChunks(chunkSize);

            expect(chunked.getRecords()).toEqual(whole.getRecords());
            expect(chunked.getStyleRanges()).toEqual(whole.getStyleRanges());
            expect(chunked.getReplacementCount()).toBe(0);
            expect(getDigest(chunked)).toBe(getDigest(whole));
        },
    );

    it("handles every split inside multibyte text", () => {
        const source =
            '<table><tbody><tr class="record" data-id="x"><td class="remark">汉字😀€&amp;中</td></tr></tbody></table>';
        const bytes = Buffer.from(source, "utf8");
        const expectedRemark = "汉字😀€&中";

        for (let split = 0; split <= bytes.length; split += 1) {
            const index = new DetailRecordIndex();
            index.write(bytes.subarray(0, split));
            index.write(bytes.subarray(split));
            index.end();

            expect(index.getReplacementCount(), `split ${split}`).toBe(0);
            expect(index.count, `split ${split}`).toBe(1);
            expect(index.at(0)?.remark, `split ${split}`).toBe(expectedRemark);
            expect(index.at(0)?.id, `split ${split}`).toBe("x");
        }
    });

    it("produces the same digest on repeated ingestion", () => {
        expect(getDigest(parseByteChunks(16_384))).toBe(
            getDigest(parseByteChunks(16_384)),
        );
    });

    it("falls back to data-record-id and id attributes", () => {
        const index = new DetailRecordIndex();
        index.write(
            '<article class="record" data-record-id="a1"><p class="remark">一</p></article>' +
                '<article class="record" id="a2"><p class="remark">二</p></article>',
        );
        index.end();

        expect(index.getRecord("a1")?.remark).toBe("一");
        expect(index.getRecord("a2")?.remark).toBe("二");
    });

    it("reports an unknown record instead of returning an empty container", () => {
        const index = parseString();
        expect(() => index.getRecordHTML("missing")).toThrow(
            "Unknown detail record id: missing",
        );
    });

    it("can use a caller-owned source when retention is disabled", () => {
        const index = new DetailRecordIndex({ retainSource: false });
        index.write(document);
        const result = index.end();

        expect(result.sourceLength).toBe(document.length);
        expect(() => index.getRecordHTML("r-1")).toThrow(
            "Source was not retained",
        );
        expect(index.getRecordHTML("r-1", document)).toContain("第一笔");
        expect(index.getStylesHTML(document).join("")).toContain(".remark");
    });
});
