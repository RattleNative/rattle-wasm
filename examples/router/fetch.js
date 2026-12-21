export function createWorker(match) {
  return getWorker(path => {
    const hit = match(path);
    return hit ? Response.json(hit) : new Response(null, { status: 404 });
  });
}

export function getWorker(respond) {
  return {
    fetch(request) {
      if (request.method !== "GET") {
        return new Response(null, { status: 405, headers: { Allow: "GET" } });
      }
      const path = new URL(request.url).pathname;
      if (path.length > 8192) return new Response(null, { status: 414 });
      return respond(path);
    },
  };
}
