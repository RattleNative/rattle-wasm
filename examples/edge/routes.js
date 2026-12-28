import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { GroupReadSpare, readGroupRows } from "../groups/http.js";
import { pooledReader } from "../groups/readers.js";

export function edgeRoutes(reduce, execute) {
  const app = new Hono();
  const spare = new GroupReadSpare();
  const binary = pooledReader();
  for (const name of ["gateway", "webhook", "analytics"]) {
    const gateway = name === "gateway";
    app.post(gateway ? "/gateway/:tenant" : "/" + name, async c => {
      const tenant = gateway ? c.req.param("tenant") : "0";
      if (gateway && !/^[1-9][0-9]{0,5}$/.test(tenant)) throw new HTTPException(400);
      const request = c.req.raw;
      const type = request.headers.get("Content-Type");
      const compact = type === "application/vnd.rattle.compact.v1; schema=" + name;
      if (!compact && type !== (gateway ? "application/json" : "application/x-ndjson")) {
        throw new HTTPException(415);
      }
      if (execute) return execute(c, name, compact, Number(tenant), spare);
      const totals = new Float64Array(66);
      let left = 1048576;
      const read = compact ? binary : readGroupRows;
      const ok = await read(request, bytes => {
        left -= bytes.length;
        if (left < 0) throw new HTTPException(413);
        reduce(name, compact, Number(tenant), bytes, totals);
        if ((gateway && totals[0] > 1) || (name === "webhook" && totals[0] > 64)) throw new HTTPException(400);
      }, spare);
      if (!ok) throw new HTTPException(413);
      const records = totals[0];
      if (gateway) {
        if (records !== 1) throw new HTTPException(400);
        return c.json({ tenant: Number(tenant), shard: totals[1], cost: totals[2] });
      }
      if (name === "webhook") return c.json({ records, net_cents: Array.from(totals.subarray(2, 2 + totals[1])) });
      const regions = Array.from({ length: 8 }, (_, region) => {
        const i = 2 + region * 4;
        return { region, requests: totals[i], hits: totals[i+1], bytes: totals[i+2], saved: totals[i+3] };
      });
      return c.json({ records, regions });
    });
  }
  return app;
}
