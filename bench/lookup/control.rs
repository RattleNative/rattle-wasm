// Benchmark the same Akashi functions through rustc's wasm32 backend.
// Setup runs once per instance, outside the timed loop.
mod parser;
mod router;
use router::{Kind, Route, Tree};
use std::cell::RefCell;
use std::sync::OnceLock;
struct State {
    routes: Vec<Route<'static>>,
    tree: Tree<'static>,
    path: [u8; 8192],
    result: [u64; 3],
}

thread_local! {
    static STATE: RefCell<State> = RefCell::new(State {
        routes: Vec::new(), tree: Tree::Leaf(Vec::new()), path: [0; 8192], result: [0;3]
    });
}

#[no_mangle]
pub extern "C" fn setup(count: usize) -> *mut u8 {
    let routes: Vec<Route<'static>> = if count == 4 {
        vec![
            (b"/health", Kind::Exact, 0),
            (b"/users", Kind::Param, 7),
            (b"/assets", Kind::Wildcard, 8),
            (b"/org", Kind::Segments(b":user/items/:item"), 9),
        ]
    } else {
        assert_eq!(count, 256);
        static PREFIXES: OnceLock<Vec<String>> = OnceLock::new();
        let prefixes = PREFIXES.get_or_init(|| (0..count).map(|i| format!("/r{i:04}")).collect());
        prefixes
            .iter()
            .enumerate()
            .map(|(i, prefix)| (prefix.as_bytes(), Kind::Param, i))
            .collect()
    };
    STATE.with_borrow_mut(|s| {
        s.tree = router::build(routes.clone(), 64);
        s.routes = routes;
        s.path.as_mut_ptr()
    })
}

#[no_mangle]
pub extern "C" fn lookup(len: usize, use_tree: bool) -> *const u64 {
    STATE.with_borrow_mut(|s| {
        let path = &s.path[..len];
        let hit = if use_tree {
            router::search(&s.tree, path)
        } else {
            router::lookup(&s.routes, path)
        };
        s.result = match hit {
            Some((id, capture)) => [id as u64, capture.as_ptr() as u64, capture.len() as u64],
            None => [0; 3],
        };
        s.result.as_ptr()
    })
}
