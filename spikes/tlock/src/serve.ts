// Serves browser/ on 127.0.0.1 for the browser run: tsx src/serve.ts [port]
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";

const dir = fileURLToPath(new URL("../browser/", import.meta.url));
const port = Number(process.argv[2] ?? 47321);
const types: Record<string, string> = { ".html": "text/html", ".js": "text/javascript", ".json": "application/json" };
createServer((req, res) => {
  const path = (req.url ?? "/").split("?")[0];
  const file = join(dir, path === "/" ? "index.html" : path.replace(/^\/+/, ""));
  if (!file.startsWith(dir)) return void res.writeHead(403).end();
  let body: Buffer;
  try {
    body = readFileSync(file);
  } catch {
    return void res.writeHead(404).end();
  }
  res.writeHead(200, { "content-type": types[extname(file)] ?? "application/octet-stream" }).end(body);
}).listen(port, "127.0.0.1", () => console.log(`http://127.0.0.1:${port}/`));
