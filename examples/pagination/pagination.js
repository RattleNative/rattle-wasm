export function bindPagination(module) {
  const api = new WebAssembly.Instance(module).exports;
  return (total, size, page) => ({
    // JS receives Wasm i32 results as signed numbers.
    pages: api["pagination::pages"](total, size) >>> 0,
    offset: api["pagination::offset"](total, size, page) >>> 0,
    count: api["pagination::count"](total, size, page) >>> 0,
  });
}
