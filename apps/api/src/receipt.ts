/** Turns OCR lines from a master unit receipt (or a win slip) into structured values. No I/O here. */
import type { DetectedReading, DetectedReceipt, DetectedValue, SlipRead } from "@suncma/shared";

export interface OcrLine { words: { text: string; confidence: number }[] }

type Field = "cashIn" | "match" | "remoteIn" | "totalOut" | "remoteOut";

const DIGIT_LOOKALIKES: Record<string, string> = { O: "0", o: "0", D: "0", l: "1", I: "1", "|": "1", S: "5", s: "5", B: "8", Z: "2", z: "2" };
const textOf = (line: OcrLine) => line.words.map((w) => w.text).join(" ");

/** Reads the last amount on a line. Characters that had to be corrected lower the confidence. */
export function readAmount(line: OcrLine): DetectedValue | null {
  let whole: DetectedValue | null = null; // used only when nothing on the line has cents
  for (let i = line.words.length - 1; i >= 0; i--) {
    const word = line.words[i]!;
    let raw = word.text.replace(/^[$=:]+/, "").replace(/(\d)[.,]$/, "$1");
    if (!/\d/.test(raw)) continue;
    let confidence = word.confidence;
    // "12414 .00" split by a gap in the print, or "12414 00" where the point was too faint to see
    const before = line.words[i - 1];
    if (/^[.,]?\d{2}$/.test(raw) && before && /^\$?\d+[.,]?$/.test(before.text)) {
      raw = `${before.text.replace(/\D/g, "")}.${raw.slice(-2)}`;
      confidence = Math.min(confidence, before.confidence);
    }
    const fixed = [...raw].map((c) => DIGIT_LOOKALIKES[c] ?? c).join("");
    if (fixed !== raw) confidence = Math.min(confidence, 60);
    // A comma right before the last two digits is a misread point; other commas group thousands.
    const m = fixed.replace(/,(?=\d{2}$)/, ".").replace(/,/g, "").match(/^(\d{1,7})(?:\.(\d{2}))?$/);
    if (!m) continue;
    if (m[2] !== undefined) return { cents: Number(m[1]) * 100 + Number(m[2]), confidence: Math.round(confidence) };
    whole ??= { cents: Number(m[1]) * 100, confidence: Math.round(Math.min(confidence, 50)) }; // amounts are always printed with cents
  }
  return whole;
}

const FIELDS: [RegExp, Field][] = [
  [/remote\s*in/i, "remoteIn"],
  [/remote\s*(out|paid)/i, "remoteOut"],
  [/match/i, "match"],
  [/(credits?|cash|cred\w*)\s*[il1]n/i, "cashIn"],
  [/tota\S?\s*(pa\S*|out)/i, "totalOut"],
];

type Fields = Partial<Record<Field, DetectedValue>>;
interface Part {
  receipt: DetectedReceipt;
  /** Values above the first machine: the rest of a machine that was cut off at the top of the photo. */
  lead: Fields;
  /** How many machines came before the first readable "<n>" heading, and that heading's number. */
  unnumbered: number;
  firstHeading: number | null;
}

const NO_TITLE = 40; // the confidence we report when no title was found

/** True with machines, or with anything only the top of a receipt has: its title, serial number, date or printed total. */
export const isReceipt = (d: DetectedReceipt): boolean =>
  d.readings.length > 0 || d.confidence !== NO_TITLE || d.serial !== null || d.printedAt !== null || d.printedTotalCents !== null;

export function parseReceipt(lines: OcrLine[]): DetectedReceipt {
  const { receipt, lead, unnumbered, firstHeading } = parsePart(lines);
  // Amounts above "<n>" belong to the machine before it, whose own heading was cut off or unreadable.
  if ((lead.cashIn || lead.totalOut) && !unnumbered && firstHeading !== null && firstHeading > 1) {
    const missing = { cents: null, confidence: 0 }, optional = { cents: 0, confidence: 100 };
    receipt.readings.unshift({
      number: firstHeading - 1, cashIn: lead.cashIn ?? missing, totalOut: lead.totalOut ?? missing,
      match: lead.match ?? optional, remoteIn: lead.remoteIn ?? optional, remoteOut: lead.remoteOut ?? optional,
    });
  }
  return receipt;
}

function parsePart(lines: OcrLine[]): Part {
  const lead: Fields = {};
  let unnumbered = 0;
  let firstHeading: number | null = null;
  const readings: DetectedReading[] = [];
  let current = null as { number: number; fields: Fields } | null;
  let serial: string | null = null;
  let printedAt: string | null = null;
  let printedTotalCents: number | null = null;
  let expectTotal = 0;
  let kind: DetectedReceipt["kind"] = "bookkeeping";
  let recognised = NO_TITLE;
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
    if (title && recognised === NO_TITLE) {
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
      if (firstHeading === null) { firstHeading = Number(header[1]); unnumbered = readings.length; }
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
    const fields = current ? current.fields : lead;
    if (!fields[field]) fields[field] = value ?? { ...missing };
  }
  finish();

  if (firstHeading === null) unnumbered = readings.length;
  return { receipt: { kind, confidence: recognised, serial, printedAt, printedTotalCents, readings }, lead, unnumbered, firstHeading };
}

const COLUMNS: Field[] = ["cashIn", "match", "remoteIn", "totalOut", "remoteOut"];
const notPrinted = (field: Field, v: DetectedValue) => field !== "cashIn" && field !== "totalOut" && v.cents === 0 && v.confidence === 100;

/** Two readings of the same printed amount. When they disagree the surer one is used, but marked for checking. */
function combine(field: Field, a: DetectedValue, b: DetectedValue): DetectedValue {
  if (b.cents === null || notPrinted(field, b)) return a;
  if (a.cents === null || notPrinted(field, a)) return b;
  const best = b.confidence > a.confidence ? b : a;
  return a.cents === b.cents ? best : { ...best, confidence: Math.min(best.confidence, 50) };
}

/**
 * Adds another photo of the same receipt. The photos may overlap, or cut a machine in two, so machines are matched by number
 * and never counted twice. Returns null when the photo holds no machine totals. `above` means the new photo is the top part.
 */
export function addPart(first: DetectedReceipt, lines: OcrLine[]): { detected: DetectedReceipt; above: boolean } | null {
  const { receipt: next, lead, unnumbered, firstHeading } = parsePart(lines);
  if (!next.readings.length && !Object.keys(lead).length) return null;
  const last = first.readings.at(-1)?.number ?? 0;
  // Machines whose heading was cut off or unreadable are numbered back from the first heading, or on from the earlier photo.
  const start = firstHeading !== null && firstHeading > unnumbered ? firstHeading - unnumbered : last + 1;
  const added = next.readings.map((r, i) => (i < unnumbered ? { ...r, number: start + i } : r));

  const byNumber = new Map(first.readings.map((r) => [r.number, { ...r }]));
  const merge = (number: number, values: Fields) => {
    const known = byNumber.get(number);
    if (!known) return;
    for (const c of COLUMNS) {
      const value = values[c];
      if (value) known[c] = combine(c, known[c], value);
    }
  };
  for (const r of added) {
    if (byNumber.has(r.number)) merge(r.number, r);
    else byNumber.set(r.number, r);
  }
  merge(firstHeading === null && !unnumbered ? last : start - 1, lead);

  const titled = next.confidence > first.confidence ? next : first;
  return {
    detected: {
      kind: titled.kind, confidence: titled.confidence, serial: first.serial ?? next.serial, printedAt: first.printedAt ?? next.printedAt,
      printedTotalCents: first.printedTotalCents ?? next.printedTotalCents, readings: [...byNumber.values()].sort((a, b) => a.number - b.number),
    },
    above: first.printedTotalCents === null && next.printedTotalCents !== null,
  };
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
