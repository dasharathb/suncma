// Regenerates the PNG icons from public/icon.svg: node icons.mjs
import sharp from "sharp";
const svg = new URL("public/icon.svg", import.meta.url).pathname;
for (const size of [192, 512]) await sharp(svg, { density: 300 }).resize(size).png().toFile(new URL(`public/icon-${size}.png`, import.meta.url).pathname);
// Maskable icons get cropped by the launcher, so this one is full bleed with room around the mark.
await sharp({ create: { width: 512, height: 512, channels: 4, background: "#8ef3c7" } })
  .composite([{ input: await sharp(svg, { density: 300 }).resize(400).png().toBuffer() }]).png()
  .toFile(new URL("public/icon-maskable.png", import.meta.url).pathname);

// Launcher icons for the installed apps.
const res = new URL("android/app/src/main/res/", import.meta.url).pathname;
const mark = (size, inner) => sharp({ create: { width: size, height: size, channels: 4, background: "#8ef3c700" } })
  .composite([{ input: Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="${inner}" height="${inner}"><g fill="none" stroke="#12211c" stroke-width="30" stroke-linecap="round" stroke-linejoin="round"><path d="M112 350 210 250l66 62 116-134"/><path d="M316 170h84v84"/><path d="M150 130v72M114 166h72"/></g></svg>`) }]).png();
for (const [name, size] of [["mdpi", 48], ["hdpi", 72], ["xhdpi", 96], ["xxhdpi", 144], ["xxxhdpi", 192]]) {
  const rounded = await sharp(svg, { density: 300 }).resize(size).png().toBuffer();
  for (const file of ["ic_launcher", "ic_launcher_round"]) await sharp(rounded).toFile(`${res}mipmap-${name}/${file}.png`);
  await mark(size * 2.25, Math.round(size * 1.35)).toFile(`${res}mipmap-${name}/ic_launcher_foreground.png`);
}
await sharp({ create: { width: 1024, height: 1024, channels: 3, background: "#8ef3c7" } })
  .composite([{ input: await mark(1024, 1024).toBuffer() }]).removeAlpha().png()
  .toFile(new URL("ios/App/App/Assets.xcassets/AppIcon.appiconset/AppIcon-512@2x.png", import.meta.url).pathname);
