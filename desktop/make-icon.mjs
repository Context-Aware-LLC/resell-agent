import { writeFile } from "node:fs/promises";
import sharp from "sharp";

// Render the same vector directly at each size to keep the small icon crisp.
const artwork = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256" viewBox="0 0 256 256">
  <defs>
    <linearGradient id="plum" x2=".8" y2="1">
      <stop stop-color="#593659"/><stop offset="1" stop-color="#24152E"/>
    </linearGradient>
    <linearGradient id="gold" x2=".1" y2="1">
      <stop stop-color="#FFF0B8"/><stop offset="1" stop-color="#F3B553"/>
    </linearGradient>
  </defs>
  <rect x="7" y="7" width="242" height="242" rx="55" fill="url(#plum)"/>
  <rect x="9" y="9" width="238" height="238" rx="53" fill="none" stroke="#EAD0EB" stroke-opacity=".23" stroke-width="4"/>
  <path fill="url(#gold)" fill-rule="evenodd"
    d="M40 142 123 59Q128 54 136 54L190 53Q203 53 203 66L202 120Q202 128 197 133L114 216Q106 224 98 216L40 158Q32 150 40 142Z
    M183 84a13 13 0 1 0-26 0 13 13 0 0 0 26 0Z"/>
  <path d="m82 146 19 19 37-41" fill="none" stroke="#32203B" stroke-width="15"
    stroke-linecap="round" stroke-linejoin="round"/>
</svg>`);

const sizes = [16, 20, 24, 32, 40, 48, 64, 128, 256];
const render = (size) => sharp(artwork, { density: size * 72 / 256 })
  .resize(size, size).png().toBuffer();

await writeFile(new URL("icon.png", import.meta.url), await render(1024));

// Windows ICO directory followed by individually encoded PNG frames.
const frames = await Promise.all(sizes.map(render));
const directory = Buffer.alloc(6 + 16 * frames.length);
directory.writeUInt16LE(1, 2);
directory.writeUInt16LE(frames.length, 4);
let offset = directory.length;
for (const [index, frame] of frames.entries()) {
  const entry = 6 + 16 * index;
  directory[entry] = directory[entry + 1] = sizes[index] % 256;
  directory.writeUInt16LE(1, entry + 4);
  directory.writeUInt16LE(32, entry + 6);
  directory.writeUInt32LE(frame.length, entry + 8);
  directory.writeUInt32LE(offset, entry + 12);
  offset += frame.length;
}
await writeFile(new URL("icon.ico", import.meta.url), Buffer.concat([directory, ...frames]));

