// Tiny local OpenAI-compatible reverse proxy: lets Tirion (vllm preset, http://localhost:8000/v1)
// talk to NVIDIA NIM's free tier. The API key comes from the NIM_API_KEY environment variable
// and is never written to disk by this script.
import http from "node:http";

const PORT = Number(process.env.NIM_PROXY_PORT ?? 8000);
const UPSTREAM = process.env.NIM_BASE_URL ?? "https://integrate.api.nvidia.com";
const KEY = process.env.NIM_API_KEY;
if (!KEY) {
  console.error("NIM_API_KEY is not set");
  process.exit(1);
}

http
  .createServer(async (req, res) => {
    try {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const body = Buffer.concat(chunks);
      const upstream = await fetch(UPSTREAM + req.url, {
        method: req.method,
        headers: {
          "content-type": req.headers["content-type"] ?? "application/json",
          accept: req.headers.accept ?? "*/*",
          authorization: `Bearer ${KEY}`,
        },
        body: ["GET", "HEAD"].includes(req.method) ? undefined : body,
      });
      const headers = {};
      upstream.headers.forEach((v, k) => {
        if (!["content-encoding", "content-length", "transfer-encoding", "connection"].includes(k)) headers[k] = v;
      });
      res.writeHead(upstream.status, headers);
      if (upstream.body) {
        for await (const chunk of upstream.body) res.write(chunk);
      }
      res.end();
    } catch (err) {
      res.writeHead(502, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: String(err) } }));
    }
  })
  .listen(PORT, "127.0.0.1", () => console.error(`nim-proxy on http://127.0.0.1:${PORT} -> ${UPSTREAM}`));
