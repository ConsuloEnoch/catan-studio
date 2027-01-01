module.exports = async function routeLocally(ctx, root) {
  // This Windows WebKit build proxies even localhost. Keep the QA requests
  // inside the test process, and forward only to our disposable loopback app.
  await ctx.route("**/*", async (route) => {
    const req = route.request(),
      url = new URL(req.url());
    if (url.origin !== root) return route.abort();
    const headers = await req.allHeaders();
    const body = req.postDataBuffer();
    delete headers["accept-encoding"];
    delete headers["connection"];
    try {
      const reply = await new Promise((ok, bad) => {
        const httpReq = require("node:http").request(
          url,
          { method: req.method(), headers, agent: false },
          (res) => {
            const chunks = [];
            res.on("data", (part) => chunks.push(part));
            res.on("error", bad);
            res.on("end", () => {
              const h = { ...res.headers };
              delete h["transfer-encoding"];
              delete h["connection"];
              delete h["content-length"];
              ok({ status: res.statusCode, headers: h, body: Buffer.concat(chunks) });
            });
          },
        );
        httpReq.on("error", bad);
        httpReq.end(body || undefined);
      });
      await route.fulfill(reply);
    } catch {
      await route.abort().catch(() => {});
    }
  });
};
