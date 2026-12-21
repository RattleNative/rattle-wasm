import module from "../../build/pagination.wasm";
import { bindPagination } from "./pagination.js";

const paginate = bindPagination(module);

function parameter(params, name) {
  const values = params.getAll(name);
  if (values.length !== 1 || !/^(0|[1-9][0-9]{0,9})$/.test(values[0])) return null;
  const n = Number(values[0]);
  return n <= 0xffffffff ? n : null;
}

export default {
  fetch(request) {
    if (request.method !== "GET") {
      return new Response(null, { status: 405, headers: { Allow: "GET" } });
    }
    const params = new URL(request.url).searchParams;
    const total = parameter(params, "total");
    const size = parameter(params, "size");
    const page = parameter(params, "page");
    if (total === null || !size || !page) {
      return new Response("Expected u32 total, positive size, and positive page.", { status: 400 });
    }
    return Response.json(paginate(total, size, page));
  },
};
