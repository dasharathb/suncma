import type { BookkeepingReport, BookkeepingRow } from "@suncma/shared";
import { Directory, Encoding, Filesystem } from "@capacitor/filesystem";
import { Share } from "@capacitor/share";
import { isNative } from "./api";

/** Browsers print the paper on screen. The installed apps have no print dialog, so they share the text instead. */
export async function printOrShare(title: string, lines: [string, string][]): Promise<void> {
  if (!isNative) return window.print();
  await Share.share({ title, text: [title, ...lines.map(([a, b]) => `${a}: ${b}`)].join("\n") }).catch(() => {});
}

// A leading = + - @ would run as a formula in a spreadsheet.
const cell = (v: string) => `"${(/^[=+\-@\t\r]/.test(v) ? `'${v}` : v).replace(/"/g, '""')}"`;

export async function exportCsv(report: BookkeepingReport, columns: { key: keyof BookkeepingRow; label: string }[], name: string): Promise<void> {
  const row = (r: BookkeepingRow) => [cell(r.machine), ...columns.map((c) => ((r[c.key] as number) / 100).toFixed(2))].join(",");
  const csv = [["Machine", ...columns.map((c) => c.label)].map(cell).join(","), ...report.rows.map(row), row(report.total)].join("\r\n") + "\r\n";
  if (isNative) {
    const file = await Filesystem.writeFile({ path: name, data: csv, directory: Directory.Cache, encoding: Encoding.UTF8 });
    await Share.share({ title: name, files: [file.uri] }).catch(() => {});
    return;
  }
  const url = URL.createObjectURL(new Blob(["\ufeff", csv], { type: "text/csv" }));
  Object.assign(document.createElement("a"), { href: url, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
