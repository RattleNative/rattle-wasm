import { compactWorker } from "../../examples/groups/compact.js";
import { cases } from "./ordered-cases.js";

export function orderedWorker(module) {
  const app = compactWorker(module, ["g16", "ordered"], { reuseReads: true });
  return {
    async fetch(request, env, ctx) {
      const url = new URL(request.url);
      const label = url.searchParams.get("case");
      const i = cases.findIndex(c => c.label === label && "/" + c.name === url.pathname);
      if (i < 0) return new Response(null, { status: 404 });
      const response = await app.fetch(request, env, ctx);
      if (!response.ok) return response;
      const bytes = new Uint8Array(await response.arrayBuffer());
      const out = new Uint8Array(1024 + i);
      if (bytes.length > out.length) return new Response(null, { status: 422 });
      out.set(bytes);
      out.fill(32, bytes.length);
      return new Response(out, { headers: { "Content-Type": "application/json" } });
    },
  };
}
