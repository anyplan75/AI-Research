import fs from "node:fs";
import path from "node:path";

const jsonl = process.argv[2];
const outDir = process.argv[3];
const text = fs.readFileSync(jsonl, "utf8");
for (const line of text.split("\n")) {
  if (!line.trim()) continue;
  let row;
  try {
    row = JSON.parse(line);
  } catch {
    continue;
  }
  if (row.role !== "assistant") continue;
  const content = row.message?.content;
  if (!Array.isArray(content)) continue;
  for (const part of content) {
    if (part.type !== "tool_use" || part.name !== "Write") continue;
    const p = part.input?.path;
    const c = part.input?.contents;
    if (!p || typeof c !== "string") continue;
    if (!p.includes("project-17/")) continue;
    const rel = p.split("project-17/")[1];
    const dest = path.join(outDir, rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, c, "utf8");
    console.log("wrote", rel, c.length);
  }
}