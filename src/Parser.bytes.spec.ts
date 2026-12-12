import { describe, expect, it } from "vitest";
import { DomUtils as DomUtilities, parseDocument } from "./index.js";
import { Parser } from "./Parser.js";

function collectText(): { parser: Parser; texts: string[] } {
    const texts: string[] = [];
    const parser = new Parser({
        ontext(text) {
            texts.push(text);
        },
    });
    return { parser, texts };
}

describe("Parser byte chunks", () => {
    it("decodes UTF-8 characters split at every byte boundary", () => {
        const input = "<p>汉字😀€</p>";
        const bytes = Buffer.from(input, "utf8");
        const expectedText = "汉字😀€";

        for (let split = 0; split <= bytes.length; split += 1) {
            const { parser, texts } = collectText();
            parser.write(bytes.subarray(0, split));
            parser.write(bytes.subarray(split));
            parser.end();

            expect(texts.join(""), `split at byte ${split}`).toBe(expectedText);
            expect(texts.join(""), `split at byte ${split}`).not.toContain(
                "\u{FFFD}",
            );
        }
    });

    it("accepts a final byte chunk passed to end", () => {
        const { parser, texts } = collectText();
        parser.write(Buffer.from("<p>汉", "utf8"));
        parser.end(Buffer.from("字</p>", "utf8"));
        expect(texts.join("")).toBe("汉字");
    });

    it("parses a complete byte document in one call", () => {
        const document = parseDocument(Buffer.from("<p>汉字</p>", "utf8"));
        expect(DomUtilities.textContent(document)).toBe("汉字");
    });

    it("flushes an incomplete byte sequence before a string chunk", () => {
        const { parser, texts } = collectText();
        parser.write(Buffer.from([0xe2, 0x82]));
        parser.write("text");
        parser.write(Buffer.from([0xac]));
        parser.end();
        expect(texts.join("")).toBe("�text�");
    });

    it("strips a leading BOM from the first byte chunk only", () => {
        const { parser, texts } = collectText();
        parser.write(Buffer.from([0xef, 0xbb, 0xbf, 0x61]));
        parser.write(Buffer.from([0xef, 0xbb, 0xbf, 0x62]));
        parser.end();
        expect(texts.join("")).toBe("a\u{FEFF}b");
    });

    it("resets decoder state when the parser is reused", () => {
        const texts: string[] = [];
        const parser = new Parser({
            ontext(text) {
                texts.push(text);
            },
        });

        parser.write(Buffer.from("<p>汉", "utf8"));
        parser.end(Buffer.from("字</p>", "utf8"));
        parser.reset();
        parser.write(Buffer.from("<p>再来</p>", "utf8"));
        parser.end();

        expect(texts.join("")).toBe("汉字再来");
    });
});
