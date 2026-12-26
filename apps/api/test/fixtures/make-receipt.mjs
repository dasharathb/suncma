// Regenerates receipt.jpg: a synthetic photo of a master unit receipt, slightly rotated, on a grey counter.
import sharp from "sharp";
const machines = [["12414.00", "9180.00"], ["3327.00", "2445.00"], ["3013.00", "470.00"], ["2223.00", "1035.00"], ["723.00", "700.00"], ["5567.00", "2390.00"], ["441.00", "285.00"]];
const row = (a, b) => `${a.padEnd(16)}=${b.padStart(14)}`;
const lines = ["          Bookeeping", "", "      Northpoint Amusement", "", "SERIAL # MGW-06-54702", "DATE : 11-24-2026   TIME : 09:21", "................................",
  "Books printed  :  4222 times", "Books Cleared  :   250 times", "Last Cleared : 11-15-2026 03:11", "................................", " All values are based on current", "            settings", "",
  "    Total of vouchers printed", "      by this master unit", "", "          $16505.00", "................................", "",
  ...machines.flatMap(([a, b], i) => [`< ${i + 1}>`, row("Credits In", a), row("Total Paid", b), ""])];
const h = 80 + lines.length * 34;
const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="760" height="${h}"><rect width="100%" height="100%" fill="#efeeea"/>
<g font-family="DejaVu Sans Mono, monospace" font-size="26" fill="#333">${lines.map((l, i) => `<text xml:space="preserve" x="50" y="${70 + i * 34}">${l.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")}</text>`).join("")}</g></svg>`;
await sharp(Buffer.from(svg)).rotate(1.2, { background: "#6d6a64" }).extend({ top: 60, bottom: 60, left: 90, right: 90, background: "#6d6a64" })
  .blur(0.7).jpeg({ quality: 70 }).toFile(new URL("receipt.jpg", import.meta.url).pathname);
