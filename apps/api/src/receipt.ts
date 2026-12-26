/** Turns OCR lines from a master unit receipt (or a win slip) into structured values. No I/O here. */
import type { DetectedReading, DetectedReceipt, DetectedValue, SlipRead } from "@suncma/shared";

export interface OcrLine { words: { text: string; confidence: number }[] }

type Field = "cashIn" | "match" | "remoteIn" | "totalOut" | "remoteOut";

const DIGIT_LOOKALIKES: Record<string, string> = { O: "0", o: "0", D: "0", l: "1", I: "1", "|": "1", S: "5", s: "5", B: "8", Z: "2", z: "2" };
const textOf = (line: OcrLine) => line.words.map((w) => w.text).join(" ");

/** Reads the last amount on a line. Characters that had to be corrected lower the confidence. */
export function readAmount(line: OcrLine): DetectedValue | null {
  for (let i = line.words.length - 1; i >= 0; i--) {
    const word = line.words[i]!;
    let raw = word.text.replace(/^[$=:]+/, "");
    if (!/\d/.test(raw)) continue;
    let confidence = word.confidence;
    // "12414 .00" split by a gap in the print
    const before = line.words[i - 1];
    if (/^[.,]\d{2}$/.test(raw) && before && /^\$?\d+$/.test(before.text)) {
      raw = before.text.replace("$", "") + raw;
      confidence = Math.min(confidence, before.confidence);
    }
    const fixed = [...raw].map((c) => DIGIT_LOOKALIKES[c] ?? c).join("");
    if (fixed !== raw) confidence = Math.min(confidence, 60);
    // A comma right before the last two digits is a misread point; other commas group thousands.
    const m = fixed.replace(/,(?=\d{2}$)/, ".").replace(/,/g, "").match(/^(\d{1,7})(?:\.(\d{2}))?$/);
    if (!m) continue;
    if (m[2] === undefined) confidence = Math.min(confidence, 50); // amounts are always printed with cents
    return { cents: Number(m[1]) * 100 + Number(m[2] ?? 0), confidence: Math.round(confidence) };
  }
  return null;
}

const FIELDS: [RegExp, Field][] = [
  [/remote\s*in/i, "remoteIn"],
  [/remote\s*(out|paid)/i, "remoteOut"],
  [/match/i, "match"],
  [/(credits?|cash|cred\w*)\s*[il1]n/i, "cashIn"],
  [/tota\S?\s*(pa\S*|out)/i, "totalOut"],
];

export function parseReceipt(lines: OcrLine[]): DetectedReceipt {
  const readings: DetectedReading[] = [];
  let current = null as { number: number; fields: Partial<Record<Field, DetectedValue>> } | null;
  let serial: string | null = null;
  let printedAt: string | null = null;
  let printedTotalCents: number | null = null;
  let expectTotal = 0;
  let kind: DetectedReceipt["kind"] = "bookkeeping";
  let recognised = 40; // what we report when no title was found
  const missing: DetectedValue = { cents: null, confidence: 0 };
  const optional: DetectedValue = { cents: 0, confidence: 100 };

  const finish = () => {
    if (!current || (!current.fields.cashIn && !current.fields.totalOut)) return;
    const f = current.fields;
    readings.push({
      number: current.number, cashIn: f.cashIn ?? missing, totalOut: f.totalOut ?? missing,
      match: f.match ?? optional, remoteIn: f.remoteIn ?? optional, remoteOut: f.remoteOut ?? optional,
    });
  };

  for (const line of lines) {
    const text = textOf(line);
    const title = !readings.length && !current && text.match(/\b(b[o0]+k+[a-z]*ing|dail(?:y|ies))\b/i);
    if (title && recognised === 40) {
      kind = /^d/i.test(title[1]!) ? "dailies" : "bookkeeping";
      recognised = Math.round(Math.max(...line.words.map((w) => w.confidence)));
    }
    serial ??= text.match(/serial\s*[#:]*\s*([A-Z0-9][A-Z0-9-]{5,})/i)?.[1] ?? null;
    if (/date/i.test(text)) {
      const d = text.match(/(\d{1,2}\s*-\s*\d{1,2}\s*-\s*\d{4})(?:.*?(\d{1,2}\s*:\s*\d{2})\b)?/);
      if (d) printedAt ??= [d[1], d[2]].filter(Boolean).join(" ").replace(/\s*([-:])\s*/g, "$1");
    }
    if (/voucher|master\s*unit/i.test(text)) { expectTotal = 3; continue; }
    if (expectTotal > 0 && !current) {
      expectTotal--;
      if (printedTotalCents === null && /\d/.test(text)) printedTotalCents = readAmount(line)?.cents ?? null;
      if (printedTotalCents !== null) expectTotal = 0;
    }

    const header = text.match(/^\W*[<(\[{«‹]\s*(\d{1,3})\s*[>)\]}»›]?\W*$/) ?? text.match(/^\W*(\d{1,3})\s*[>)\]}»›]\W*$/);
    if (header) {
      finish();
      current = { number: Number(header[1]), fields: {} };
      continue;
    }
    const field = FIELDS.find(([re]) => re.test(text))?.[1];
    if (!field) continue;
    const value = readAmount(line);
    if (field === "cashIn" && (!current || current.fields.cashIn)) {
      // The "<n>" heading was unreadable, so carry on counting and mark the value for checking.
      const last: number = current?.number ?? 0;
      finish();
      current = { number: last + 1, fields: {} };
      if (value) value.confidence = Math.min(value.confidence, 50);
    }
    if (current && !current.fields[field]) current.fields[field] = value ?? { ...missing };
  }
  finish();

  return { kind, confidence: recognised, serial, printedAt, printedTotalCents, readings };
}

/** Best effort: win slip layouts vary, so whatever isn't found is left for the person to type. */
export function parseSlip(lines: OcrLine[]): SlipRead {
  const all = lines.map(textOf);
  const text = all.join("\n");
  const amountLine = lines.find((l, i) => /amount|total|win\b|paid|voucher/i.test(all[i]!) && readAmount(l)) ??
    lines.find((_, i) => /\$\s*\d/.test(all[i]!));
  return {
    slipNumber: text.match(/\b(WS-?\d{3,})\b/i)?.[1]?.toUpperCase() ??
      text.match(/(?:slip|ticket|voucher)\s*(?:no\.?|number|#)?\s*[:#]?\s*([A-Z0-9-]*\d{3,})/i)?.[1]?.toUpperCase() ?? null,
    machineNumber: Number(text.match(/(?:machine|unit|game)\s*(?:no\.?|#)?\s*[:#]?\s*(\d{1,3})\b/i)?.[1]) || null,
    amountCents: (amountLine && readAmount(amountLine)?.cents) || null,
  };
}
