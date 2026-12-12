/* eslint-disable unicorn/consistent-class-member-order -- Keep the public API grouped ahead of parsing internals. */
import { type Handler, Parser, type ParserOptions } from "./Parser.js";

/** A range of UTF-16 offsets in the decoded source document. */
export interface DetailSourceRange {
    /** Offset of the first character of the element's opening tag. */
    startIndex: number;
    /** Offset of the closing `>` of the element's closing tag. */
    endIndex: number;
}

/** A compact locator for one detail record. */
export interface DetailRecordLocator extends DetailSourceRange {
    /** Record identifier read from the configured ID attribute. */
    readonly id: string;
    /** One-based document order. */
    readonly ordinal: number;
    /** Decoded remark text. */
    readonly remark: string;
    /** Field values captured for this record. */
    readonly fields: Readonly<Record<string, string>>;
}

/** Options for {@link DetailRecordIndex}. */
export interface DetailRecordIndexOptions {
    /**
     * Optional tag name used to identify records. By default any element with
     * the configured class and ID attribute is treated as a record.
     */
    recordTag?: string;
    /** Class token used to identify record elements. Defaults to `record`. */
    recordClassName?: string;
    /** Attribute containing the record ID. Defaults to `data-id`. */
    recordIdAttribute?: string;
    /** Class token used to identify the remark field. Defaults to `remark`. */
    fieldClassName?: string;
    /** Attribute containing a field name. Defaults to `data-field`. */
    fieldAttribute?: string;
    /** Parser options passed through to the underlying parser. */
    parserOptions?: ParserOptions;
    /**
     * Retain decoded source chunks so records and styles can be extracted
     * later without the caller keeping a second copy of the document.
     * Defaults to `true`.
     */
    retainSource?: boolean;
}

/** Result returned after a complete document has been indexed. */
export interface DetailIndexResult {
    readonly count: number;
    readonly records: readonly DetailRecordLocator[];
    readonly styleRanges: readonly DetailSourceRange[];
    readonly replacementCount: number;
    readonly sourceLength: number;
}

interface ResolvedDetailOptions {
    recordTag: string;
    recordClassName: string;
    recordIdAttribute: string;
    fieldClassName: string;
    fieldAttribute: string;
    parserOptions?: ParserOptions;
    retainSource: boolean;
}

interface ActiveRecord {
    readonly id: string;
    readonly ordinal: number;
    readonly startIndex: number;
    remark: string;
}

interface ActiveField {
    readonly record: ActiveRecord;
    readonly parts: string[];
}

interface ElementFrame {
    readonly record?: ActiveRecord;
    readonly field?: ActiveField;
    readonly styleStart?: number;
}

class CompactDetailRecord implements DetailRecordLocator {
    private readonly fieldName: string;
    readonly id: string;
    readonly ordinal: number;
    readonly startIndex: number;
    readonly endIndex: number;
    readonly remark: string;

    constructor(
        id: string,
        ordinal: number,
        startIndex: number,
        endIndex: number,
        remark: string,
        fieldName: string,
    ) {
        this.id = id;
        this.ordinal = ordinal;
        this.startIndex = startIndex;
        this.endIndex = endIndex;
        this.remark = remark;
        this.fieldName = fieldName;
    }

    get fields(): Readonly<Record<string, string>> {
        return { [this.fieldName]: this.remark };
    }
}

const replacementCharacter = "\u{FFFD}";

function hasClass(className: string, expectedClassName: string): boolean {
    return (
        className === expectedClassName ||
        className.startsWith(`${expectedClassName} `) ||
        className.endsWith(` ${expectedClassName}`) ||
        className.includes(` ${expectedClassName} `)
    );
}

/**
 * Streaming, DOM-free index for detail pages made of repeated records.
 *
 * Instead of building a DOM tree (which can use hundreds of megabytes for a
 * large page), this keeps one compact locator per record plus the decoded
 * source chunks needed to extract a record later. Offsets are UTF-16 offsets
 * into the concatenation of all decoded chunks passed to {@link write}.
 */
export class DetailRecordIndex {
    private readonly parser: Parser;
    private readonly options: ResolvedDetailOptions;
    private readonly records: CompactDetailRecord[] = [];
    private readonly recordsById = new Map<string, CompactDetailRecord>();
    private readonly styleRanges: DetailSourceRange[] = [];
    private readonly elementNames: string[] = [];
    private readonly elementFrames: Array<ElementFrame | undefined> = [];
    private readonly recordStack: ActiveRecord[] = [];
    private readonly fieldStack: ActiveField[] = [];
    private readonly sourceChunks: string[] = [];
    private readonly sourceStarts: number[] = [];
    private sourceLength = 0;
    private replacementCount = 0;
    private decoder: TextDecoder | null = null;
    private hasDecodedText = false;
    private ended = false;

    private readonly handler: Partial<Handler> = {
        onopentag: (name, attribs) => this.handleOpenTag(name, attribs),
        ontext: (data) => this.handleText(data),
        onclosetag: (name) => this.handleCloseTag(name),
    };

    constructor(options: DetailRecordIndexOptions = {}) {
        const resolvedOptions: ResolvedDetailOptions = {
            recordTag: options.recordTag ?? "",
            recordClassName: options.recordClassName ?? "record",
            recordIdAttribute: options.recordIdAttribute ?? "data-id",
            fieldClassName: options.fieldClassName ?? "remark",
            fieldAttribute: options.fieldAttribute ?? "data-field",
            retainSource: options.retainSource ?? true,
        };
        if (options.parserOptions) {
            resolvedOptions.parserOptions = options.parserOptions;
        }
        this.options = resolvedOptions;
        this.parser = new Parser(this.handler, this.options.parserOptions);
    }

    /**
     * Feeds a string or UTF-8 byte chunk to the index. Byte chunks are decoded
     * incrementally, including characters split across network boundaries.
     * @param chunk
     */
    write(chunk: string | Uint8Array): void {
        if (this.ended) {
            throw new Error("Cannot write to a finished DetailRecordIndex");
        }

        if (typeof chunk === "string") {
            if (chunk.length > 0 && this.decoder) {
                const trailing = this.decoder.decode();
                this.decoder = null;
                this.acceptText(trailing);
            }
            this.acceptText(chunk);
            return;
        }

        this.decoder ??= new TextDecoder(
            "utf-8",
            this.hasDecodedText ? { ignoreBOM: true } : undefined,
        );
        this.acceptText(this.decoder.decode(chunk, { stream: true }));
    }

    /** Finishes parsing and returns the compact index. */
    end(): DetailIndexResult {
        if (this.ended) {
            throw new Error("DetailRecordIndex.end() called more than once");
        }
        if (this.decoder) {
            const trailing = this.decoder.decode();
            this.decoder = null;
            this.acceptText(trailing);
        }
        this.ended = true;
        this.parser.end();
        return {
            count: this.records.length,
            records: this.records,
            styleRanges: this.styleRanges,
            replacementCount: this.replacementCount,
            sourceLength: this.sourceLength,
        };
    }

    /** Number of records indexed so far. */
    get count(): number {
        return this.records.length;
    }

    /**
     * Returns the locator for a record ID, or `undefined` when absent.
     * @param id
     */
    getRecord(id: string): DetailRecordLocator | undefined {
        return this.recordsById.get(id);
    }

    /**
     * Returns a record by zero-based document order.
     * @param index
     */
    at(index: number): DetailRecordLocator | undefined {
        return this.records[index];
    }

    /** Returns all record locators in document order. */
    getRecords(): readonly DetailRecordLocator[] {
        return this.records;
    }

    /** Returns ranges for every `<style>` element in document order. */
    getStyleRanges(): readonly DetailSourceRange[] {
        return this.styleRanges;
    }

    /** Number of Unicode replacement characters observed in text events. */
    getReplacementCount(): number {
        return this.replacementCount;
    }

    /**
     * Extracts the original outer HTML for one indexed record.
     *
     * When `source` is omitted, chunks retained by this index are used.
     * @param id
     * @param source
     */
    getRecordHTML(id: string, source?: string): string {
        const record = this.recordsById.get(id);
        if (!record) {
            throw new Error(`Unknown detail record id: ${id}`);
        }
        return this.extractRange(source, record);
    }

    /**
     * Extracts every `<style>` element captured while parsing.
     *
     * When `source` is omitted, chunks retained by this index are used.
     * @param source
     */
    getStylesHTML(source?: string): string[] {
        return this.styleRanges.map((range) =>
            this.extractRange(source, range),
        );
    }

    /**
     * Returns the record's outer container together with all style blocks.
     *
     * When `source` is omitted, chunks retained by this index are used.
     * @param id
     * @param source
     */
    locate(
        id: string,
        source?: string,
    ): { record: DetailRecordLocator; outerHTML: string; styles: string[] } {
        const record = this.recordsById.get(id);
        if (!record) {
            throw new Error(`Unknown detail record id: ${id}`);
        }
        return {
            record,
            outerHTML: this.extractRange(source, record),
            styles: this.getStylesHTML(source),
        };
    }

    private acceptText(text: string): void {
        if (text.length === 0) {
            return;
        }

        this.hasDecodedText = true;
        this.sourceLength += text.length;
        if (this.options.retainSource) {
            this.sourceStarts.push(this.sourceLength - text.length);
            this.sourceChunks.push(text);
        }
        this.parser.write(text);
    }

    private extractRange(
        source: string | undefined,
        range: DetailSourceRange,
    ): string {
        if (source !== undefined) {
            return source.slice(range.startIndex, range.endIndex + 1);
        }
        if (!this.options.retainSource) {
            throw new Error(
                "Source was not retained; pass the decoded document to extract a range",
            );
        }
        return this.sliceRetainedSource(range.startIndex, range.endIndex + 1);
    }

    private sliceRetainedSource(start: number, end: number): string {
        const clampedStart = Math.max(0, start);
        const clampedEnd = Math.min(this.sourceLength, end);
        if (clampedStart >= clampedEnd) {
            return "";
        }

        let low = 0;
        let high = this.sourceStarts.length - 1;
        while (low < high) {
            const middle = Math.ceil((low + high) / 2);
            if (this.sourceStarts[middle] <= clampedStart) {
                low = middle;
            } else {
                high = middle - 1;
            }
        }

        const pieces: string[] = [];
        for (
            let index = low;
            index < this.sourceChunks.length &&
            this.sourceStarts[index] < clampedEnd;
            index++
        ) {
            const chunkStart = this.sourceStarts[index];
            const chunk = this.sourceChunks[index];
            const pieceStart = Math.max(0, clampedStart - chunkStart);
            const pieceEnd = Math.min(chunk.length, clampedEnd - chunkStart);
            if (pieceStart < pieceEnd) {
                pieces.push(chunk.slice(pieceStart, pieceEnd));
            }
        }
        return pieces.join("");
    }

    private readRecordId(attribs: {
        [key: string]: string;
    }): string | undefined {
        const id =
            attribs[this.options.recordIdAttribute] ??
            (this.options.recordIdAttribute === "data-id"
                ? (attribs["data-record-id"] ?? attribs["id"])
                : undefined);
        return id === "" ? undefined : id;
    }

    private handleOpenTag(
        name: string,
        attribs: { [key: string]: string },
    ): void {
        this.elementNames.push(name);
        const className = attribs["class"] ?? "";
        const isRecord =
            (this.options.recordTag === "" ||
                name === this.options.recordTag) &&
            className !== "" &&
            hasClass(className, this.options.recordClassName);

        if (isRecord) {
            const id = this.readRecordId(attribs);
            if (id !== undefined) {
                const record: ActiveRecord = {
                    id,
                    ordinal: this.records.length + 1,
                    startIndex: this.parser.startIndex,
                    remark: "",
                };
                this.recordStack.push(record);
                this.elementFrames.push({ record });
                return;
            }
        }

        const fieldName = attribs[this.options.fieldAttribute];
        const isField =
            this.recordStack.length > 0 &&
            (fieldName === this.options.fieldClassName ||
                hasClass(className, this.options.fieldClassName));

        if (isField) {
            const record = this.recordStack[this.recordStack.length - 1];
            const field: ActiveField = { record, parts: [] };
            this.fieldStack.push(field);
            this.elementFrames.push({ field });
            return;
        }

        if (name === "style") {
            this.elementFrames.push({ styleStart: this.parser.startIndex });
            return;
        }

        this.elementFrames.push(undefined);
    }

    private handleText(data: string): void {
        if (data.includes(replacementCharacter)) {
            for (const character of data) {
                if (character === replacementCharacter) {
                    this.replacementCount++;
                }
            }
        }

        this.fieldStack.at(-1)?.parts.push(data);
    }

    private handleCloseTag(name: string): void {
        if (this.elementNames.pop() !== name) {
            return;
        }
        const frame = this.elementFrames.pop();
        if (!frame) {
            return;
        }

        if (frame.field) {
            frame.field.record.remark = frame.field.parts.join("");
            const fieldIndex = this.fieldStack.lastIndexOf(frame.field);
            if (fieldIndex !== -1) {
                this.fieldStack.splice(fieldIndex, 1);
            }
        }

        if (frame.record) {
            const { record } = frame;
            const locator = new CompactDetailRecord(
                record.id,
                record.ordinal,
                record.startIndex,
                this.parser.endIndex,
                record.remark,
                this.options.fieldClassName,
            );
            this.records.push(locator);
            this.recordsById.set(locator.id, locator);

            const recordIndex = this.recordStack.lastIndexOf(record);
            if (recordIndex !== -1) {
                this.recordStack.splice(recordIndex, 1);
            }
        }

        if (frame.styleStart !== undefined) {
            this.styleRanges.push({
                startIndex: frame.styleStart,
                endIndex: this.parser.endIndex,
            });
        }
    }
}
