import { HTTPException } from "hono/http-exception";
import { edgeRoutes } from "../../examples/edge/routes.js";

const decoder = new TextDecoder("utf-8", { fatal: true });

// The JS controls measure the same routing and response costs on valid rows.
export function jsWorker() {
  return edgeRoutes((name, compact, tenant, bytes, out) => {
    function apply(flag, code, value) {
      if (typeof flag !== "boolean" || !Number.isInteger(code) || code < 0 || code > 65535 ||
          !Number.isInteger(value) || value < 0 || value > 4294967295) throw new HTTPException(400);
      out[0]++;
      if (name === "webhook") {
        if (flag && code === 840) out[2 + out[1]++] = Math.floor(value * 98 / 100);
        return;
      }
      if (code >= 8) throw new HTTPException(400);
      if (name === "gateway") {
        if (!value || value > 10000) throw new HTTPException(400);
        out[1] = code * 16 + tenant % 16;
        out[2] = value * (flag ? 2 : 1);
      } else {
        const i = 2 + 4 * code;
        out[i]++;
        out[i+1] += Number(flag);
        out[i+2] += value;
        if (flag) out[i+3] += value;
      }
    }

    if (compact) {
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
      for (let p = 0; p < bytes.length; p += 4) {
        const word = view.getUint32(p, true);
        let value = word >>> 17 & 16383;
        if (word >>> 31) {
          p += 4;
          if (p >= bytes.length) throw new HTTPException(400);
          const high = view.getUint32(p, true);
          if (!high || high > 262143) throw new HTTPException(400);
          value += high * 16384;
        }
        apply(Boolean(word & 65536), word & 65535, value);
      }
      return;
    }
    try {
      const text = decoder.decode(bytes);
      for (let start = 0; start < text.length;) {
        let end = text.indexOf("\n", start);
        if (end < 0) end = text.length;
        const row = JSON.parse(text.slice(start, end));
        if (name === "gateway") apply(row.priority, row.region, row.units);
        else if (name === "webhook") apply(row.paid, row.currency, row.cents);
        else apply(row.hit, row.region, row.bytes);
        start = end + 1;
      }
    } catch {
      throw new HTTPException(400);
    }
  });
}
