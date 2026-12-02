// Width and height of an image under public/, for link previews (og:image:width/height).
// Facebook only shows a link's photo on its first share when the page states the size.
// Reads just the JPEG/PNG header; results are cached for the life of the server.
const fs = require("fs");
const path = require("path");

const PUBLIC = path.join(__dirname, "..", "public");
const cache = new Map();

function read(file) {
  const b = fs.readFileSync(file);
  if (b.readUInt32BE(0) === 0x89504e47) return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) }; // PNG
  let i = 2; // JPEG: walk the markers to the frame header (SOF0-SOF15, except 4, 8, 12)
  while (i < b.length - 9) {
    if (b[i] !== 0xff) { i++; continue; }
    const m = b[i + 1];
    if (m >= 0xc0 && m <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(m)) return { height: b.readUInt16BE(i + 5), width: b.readUInt16BE(i + 7) };
    i += 2 + b.readUInt16BE(i + 2);
  }
  return null;
}

// "/img/photos/x.jpg" -> { width, height } or null (never throws).
function size(urlPath) {
  if (cache.has(urlPath)) return cache.get(urlPath);
  let out = null;
  try {
    const file = path.join(PUBLIC, path.normalize(urlPath).replace(/^(\.\.[/\\])+/, ""));
    if (file.startsWith(PUBLIC)) out = read(file);
  } catch (e) { out = null; }
  cache.set(urlPath, out);
  return out;
}

module.exports = { size };
