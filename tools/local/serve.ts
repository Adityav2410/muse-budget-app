// Opens the app on this computer: bun tools/local/serve.ts (see README there).
import { join } from "node:path";
import tailwind from "bun-plugin-tailwind";
import { makeHarness } from "./harness";

const appDir = process.env.LOCAL_APP_DIR!;
const port = Number(process.env.PORT ?? 4600);
const built = await Bun.build({
  entrypoints: [join(appDir, "client/index.html")],
  outdir: join(appDir, "client/dist"),
  plugins: [tailwind],
  define: { "process.env.NODE_ENV": '"production"' },
  minify: false,
  sourcemap: "linked",
});
if (!built.success) { for (const l of built.logs) console.error(l); process.exit(1); }
const h = await makeHarness(appDir);
Bun.serve({
  port,
  async fetch(req) {
    const url = new URL(req.url);
    if (url.pathname.endsWith("/actions") && req.method === "POST") {
      const { action, args } = (await req.json()) as { action: string; args: unknown };
      try { return Response.json({ ok: true, result: await h.run(action, args) }); }
      catch (e) { return Response.json({ ok: false, error: e instanceof Error ? e.message : String(e) }); }
    }
    const file = Bun.file(join(appDir, "client/dist", url.pathname === "/" ? "index.html" : url.pathname));
    return (await file.exists()) ? new Response(file) : new Response("Not found", { status: 404 });
  },
});
console.log(`Budget AI is open at http://localhost:${port}`);
