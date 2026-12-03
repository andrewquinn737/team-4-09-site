// Entity relationship diagram, generated from the live database catalog (never drawn by
// hand), so it always matches the real tables, columns, keys and relationships.
// Output: an SVG string with crow's-foot notation.
//   Parent end:  ||  exactly one (FK column is NOT NULL)   o|  zero or one (FK can be NULL)
//   Child end:   >o  zero or many                          |o  zero or one (FK is UNIQUE)
const { pool } = require("../db");

const W = 270;          // table box width
const HEAD = 34;        // table header height
const ROW = 20;         // column row height
const COL_GAP = 150;    // horizontal gap between levels
const ROW_GAP = 34;     // vertical gap between tables in a level
const PAD = 40;

async function readSchema() {
  const tables = (await pool.query(`
    select c.relname as name, coalesce(obj_description(c.oid, 'pg_class'), '') as comment
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind = 'r' order by c.relname`)).rows;
  const columns = (await pool.query(`
    select c.relname as table_name, a.attname as name, format_type(a.atttypid, a.atttypmod) as type,
           not a.attnotnull as nullable, a.attnum
    from pg_attribute a join pg_class c on c.oid = a.attrelid join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind = 'r' and a.attnum > 0 and not a.attisdropped
    order by c.relname, a.attnum`)).rows;
  const keys = (await pool.query(`
    select con.conname as name, con.contype as type, c.relname as table_name,
           array(select a.attname::text from unnest(con.conkey) with ordinality k(n, o) join pg_attribute a on a.attrelid = con.conrelid and a.attnum = k.n order by k.o) as cols,
           f.relname as ref_table,
           array(select a.attname::text from unnest(con.confkey) with ordinality k(n, o) join pg_attribute a on a.attrelid = con.confrelid and a.attnum = k.n order by k.o) as ref_cols,
           con.confdeltype as on_delete
    from pg_constraint con join pg_class c on c.oid = con.conrelid join pg_namespace n on n.oid = c.relnamespace
    left join pg_class f on f.oid = con.confrelid
    where n.nspname = 'public' and con.contype in ('p', 'f', 'u')`)).rows;

  const byName = Object.fromEntries(tables.map((t) => [t.name, { ...t, columns: [], pk: [], unique: [] }]));
  for (const c of columns) byName[c.table_name]?.columns.push({ name: c.name, type: shortType(c.type), nullable: c.nullable, fk: null });
  const fks = [];
  for (const k of keys) {
    const t = byName[k.table_name];
    if (!t) continue;
    if (k.type === "p") t.pk = k.cols;
    if (k.type === "u") t.unique.push(k.cols.join(","));
    if (k.type === "f" && byName[k.ref_table]) {
      fks.push({ name: k.name, from: k.table_name, cols: k.cols, to: k.ref_table, refCols: k.ref_cols,
        onDelete: { a: "no action", r: "restrict", c: "cascade", n: "set null", d: "set default" }[k.on_delete] || "" });
    }
  }
  for (const fk of fks) {
    const t = byName[fk.from];
    for (const col of t.columns) if (fk.cols.includes(col.name)) col.fk = fk;
    fk.nullable = fk.cols.some((name) => t.columns.find((c) => c.name === name)?.nullable);
    fk.unique = t.unique.includes(fk.cols.join(",")) || t.pk.join(",") === fk.cols.join(",");
  }
  return { tables: Object.values(byName), fks };
}

function shortType(t) {
  return t.replace("character varying", "varchar").replace("timestamp with time zone", "timestamptz")
    .replace("timestamp without time zone", "timestamp").replace(/^numeric\((\d+),(\d+)\)$/, "numeric($1,$2)");
}

// Place tables in columns ("levels"): a table goes one level to the right of every table
// it points to, so relationships read left (parent) to right (child).
function layout(schema) {
  const { tables, fks } = schema;
  const parents = Object.fromEntries(tables.map((t) => [t.name, new Set()]));
  for (const fk of fks) if (fk.from !== fk.to) parents[fk.from].add(fk.to);
  const level = {};
  const visiting = new Set();
  function lvl(name) {
    if (level[name] !== undefined) return level[name];
    if (visiting.has(name)) return 0; // cycle guard
    visiting.add(name);
    let l = 0;
    for (const p of parents[name]) l = Math.max(l, lvl(p) + 1);
    visiting.delete(name);
    return (level[name] = l);
  }
  tables.forEach((t) => lvl(t.name));

  // Tables with no relationships at all go in their own column at the far right.
  const related = new Set(fks.flatMap((f) => [f.from, f.to]));
  const maxLevel = Math.max(0, ...tables.filter((t) => related.has(t.name)).map((t) => level[t.name]));
  for (const t of tables) if (!related.has(t.name)) level[t.name] = maxLevel + 1;

  const columnsByLevel = {};
  for (const t of tables) (columnsByLevel[level[t.name]] ||= []).push(t);

  // Order tables within a column near the tables they point to (fewer crossing lines).
  const pos = {};
  const height = (t) => HEAD + t.columns.length * ROW + 8;
  const levels = Object.keys(columnsByLevel).map(Number).sort((a, b) => a - b);
  for (const l of levels) {
    const list = columnsByLevel[l];
    list.sort((a, b) => {
      const score = (t) => {
        const ys = [...parents[t.name]].map((p) => pos[p]?.y).filter((y) => y !== undefined);
        return ys.length ? ys.reduce((s, y) => s + y, 0) / ys.length : Infinity;
      };
      return score(a) - score(b) || a.name.localeCompare(b.name);
    });
    let y = PAD;
    for (const t of list) {
      pos[t.name] = { x: PAD + l * (W + COL_GAP), y, h: height(t), level: l };
      y += height(t) + ROW_GAP;
    }
  }
  const width = PAD * 2 + (levels.length ? Math.max(...levels) + 1 : 1) * (W + COL_GAP) - COL_GAP;
  const heightAll = Math.max(...Object.values(pos).map((p) => p.y + p.h)) + PAD;
  return { pos, width, height: heightAll };
}

// Diagram styles. Served as /admin/db/erd.css (the site's security policy blocks inline
// <style>), and folded into the file when someone downloads the diagram.
const ERD_CSS = `
.erd-box{fill:#fff;stroke:#C9D3DC;stroke-width:1.5}.erd-head{fill:#123B5C}.erd-name{fill:#fff;font:700 14px Inter,Arial,sans-serif}
.erd-stripe{fill:#F5F7F9}.erd-key{fill:#C2412D;font:800 10px Arial,sans-serif}.erd-col{fill:#1E2A36;font:13px Arial,sans-serif}
.is-pk .erd-col{font-weight:700}.erd-type{fill:#6B7683;font:11px ui-monospace,Menlo,monospace}
.erd-line{fill:none;stroke:#7C8C9C;stroke-width:1.6}.erd-mark{fill:none;stroke:#3F5163;stroke-width:1.8}.erd-ring{fill:#fff;stroke:#3F5163;stroke-width:1.6}
.erd-rel.is-hot .erd-line{stroke:#1B6E6E;stroke-width:3}.erd-rel.is-hot .erd-mark,.erd-rel.is-hot .erd-ring{stroke:#1B6E6E}
.erd-dim{opacity:.15}.erd-table{cursor:pointer}.erd-table.is-hot .erd-box{stroke:#1B6E6E;stroke-width:3}
`;

const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function rowY(p, table, colName) {
  const i = Math.max(0, table.columns.findIndex((c) => c.name === colName));
  return p.y + HEAD + i * ROW + ROW / 2 + 4;
}

// Crow's-foot ends. dir = -1 means the line leaves the box to the left, +1 to the right.
function childEnd(x, y, dir, fk) {
  const tip = x + dir * 14;
  const parts = fk.unique
    ? [`M${x + dir * 10},${y - 6}L${x + dir * 10},${y + 6}`]                                    // one
    : [`M${tip},${y}L${x},${y - 7}`, `M${tip},${y}L${x},${y}`, `M${tip},${y}L${x},${y + 7}`];  // many
  return `<path d="${parts.join("")}" class="erd-mark"/><circle cx="${x + dir * 21}" cy="${y}" r="4" class="erd-ring"/>`;
}
function parentEnd(x, y, dir, fk) {
  const bar = (d) => `M${x + dir * d},${y - 6}L${x + dir * d},${y + 6}`;
  return fk.nullable
    ? `<path d="${bar(9)}" class="erd-mark"/><circle cx="${x + dir * 18}" cy="${y}" r="4" class="erd-ring"/>`
    : `<path d="${bar(8) + bar(13)}" class="erd-mark"/>`;
}

async function buildSvg() {
  const schema = await readSchema();
  const { pos, width, height } = layout(schema);
  const byName = Object.fromEntries(schema.tables.map((t) => [t.name, t]));
  const out = [];

  // Relationship lines first, so tables draw on top of them.
  for (const fk of schema.fks) {
    const c = pos[fk.from], p = pos[fk.to];
    const cy = rowY(c, byName[fk.from], fk.cols[0]);
    const py = rowY(p, byName[fk.to], fk.refCols[0]);
    let d, ends;
    if (fk.from === fk.to) {
      // Points to its own table: loop out of the right side.
      const x = c.x + W;
      d = `M${x},${cy} C${x + 70},${cy} ${x + 70},${py} ${x},${py}`;
      ends = childEnd(x, cy, 1, fk) + parentEnd(x, py, 1, fk);
    } else if (p.level < c.level) {
      // Normal case: parent to the left.
      const x1 = c.x, x2 = p.x + W;
      const bend = Math.max(60, (x1 - x2) / 2);
      d = `M${x1},${cy} C${x1 - bend},${cy} ${x2 + bend},${py} ${x2},${py}`;
      ends = childEnd(x1, cy, -1, fk) + parentEnd(x2, py, 1, fk);
    } else {
      // Parent in the same column or to the right: go around the right side.
      const x1 = c.x + W, x2 = p.x + W;
      d = `M${x1},${cy} C${x1 + 90},${cy} ${x2 + 90},${py} ${x2},${py}`;
      ends = childEnd(x1, cy, 1, fk) + parentEnd(x2, py, 1, fk);
    }
    const title = `${fk.from}.${fk.cols.join(", ")} → ${fk.to}.${fk.refCols.join(", ")} (${fk.nullable ? "optional" : "required"}; on delete ${fk.onDelete})`;
    out.push(`<g class="erd-rel" data-from="${esc(fk.from)}" data-to="${esc(fk.to)}"><title>${esc(title)}</title><path d="${d}" class="erd-line"/>${ends}</g>`);
  }

  for (const t of schema.tables) {
    const p = pos[t.name];
    const rows = t.columns.map((col, i) => {
      const y = p.y + HEAD + i * ROW;
      const isPk = t.pk.includes(col.name);
      const key = isPk && col.fk ? "PK FK" : isPk ? "PK" : col.fk ? "FK" : "";
      return `<g class="erd-row${isPk ? " is-pk" : ""}${col.fk ? " is-fk" : ""}">` +
        (i % 2 ? `<rect x="${p.x + 1}" y="${y + 4}" width="${W - 2}" height="${ROW}" class="erd-stripe"/>` : "") +
        `<text x="${p.x + 10}" y="${y + 18}" class="erd-key">${key}</text>` +
        `<text x="${p.x + 50}" y="${y + 18}" class="erd-col">${esc(col.name)}${col.nullable ? "" : " *"}</text>` +
        `<text x="${p.x + W - 10}" y="${y + 18}" class="erd-type" text-anchor="end">${esc(col.type.length > 18 ? col.type.slice(0, 17) + "…" : col.type)}</text></g>`;
    }).join("");
    out.push(`<g class="erd-table" data-table="${esc(t.name)}"${require("./dbadmin").isHidden(t.name) ? ' data-hidden="1"' : ""} tabindex="0" role="button" aria-label="${esc(t.name)} table, ${t.columns.length} columns">` +
      `<rect x="${p.x}" y="${p.y}" width="${W}" height="${p.h}" rx="10" class="erd-box"/>` +
      `<path d="M${p.x},${p.y + 10}a10,10 0 0 1 10,-10h${W - 20}a10,10 0 0 1 10,10v${HEAD - 10}h-${W}z" class="erd-head"/>` +
      `<text x="${p.x + 12}" y="${p.y + 22}" class="erd-name">${esc(t.name)}</text>${rows}</g>`);
  }

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-labelledby="erd-title">` +
    `<title id="erd-title">Entity relationship diagram of the SRCA database: ${schema.tables.length} tables, ${schema.fks.length} relationships</title>` +
    `<rect width="${width}" height="${height}" fill="#FAFBFC"/>${out.join("")}</svg>`;
  return { svg, tables: schema.tables.length, relationships: schema.fks.length, schema };
}

module.exports = { buildSvg, ERD_CSS };
