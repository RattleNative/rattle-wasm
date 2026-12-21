
// The caller writes the request only between prepare and dispatch. No host
// callbacks or suspension points occur while a buffer is borrowed.
use std::cell::RefCell;

thread_local! {
    static SERVICE: Service = service();
    static INPUT: RefCell<Vec<u8>> = RefCell::new(Vec::new());
    static OUTPUT: RefCell<Vec<u8>> = RefCell::new(Vec::new());
}

#[no_mangle]
pub extern "C" fn prepare(len: usize) -> *mut u8 {
    assert!(len <= 8192 + 32768 + 65536);
    INPUT.with_borrow_mut(|v| {
        v.resize(len, 0);
        v.as_mut_ptr()
    })
}

#[no_mangle]
pub extern "C" fn dispatch(method: u32, path_len: usize, query_len: usize, fields_len: usize) -> *const u8 {
    let method = match method {
        0 => Method::Get,
        1 => Method::Post,
        2 => Method::Put,
        3 => Method::Delete,
        4 => Method::Options,
        _ => panic!("unknown method"),
    };
    let response = INPUT.with_borrow(|input| {
        let (path, rest) = input.split_at(path_len);
        let (query, rest) = rest.split_at(query_len);
        let (fields, body) = rest.split_at(fields_len);
        SERVICE.with(|app| app.request_parts(
            method, std::str::from_utf8(path).unwrap(), std::str::from_utf8(query).unwrap(),
            fields, body, None,
        ).unwrap())
    });
    OUTPUT.with_borrow_mut(|out| {
        // Three little-endian u32 words, NUL-delimited ASCII fields, UTF-8 body.
        out.clear();
        out.extend_from_slice(&(response.status as u32).to_le_bytes());
        out.extend_from_slice(&[0; 8]);
        for (name, value) in response.headers() {
            out.extend_from_slice(name.as_bytes());
            out.push(0);
            out.extend_from_slice(value.as_bytes());
            out.push(0);
        }
        if response.header("content-type").is_none() && !matches!(response.status, 204 | 304) {
            out.extend_from_slice(b"content-type\0");
            if response.is_json {
                out.extend_from_slice(b"application/json\0");
            } else {
                out.extend_from_slice(b"text/plain; charset=UTF-8\0");
            }
        }
        let fields_len = (out.len() - 12) as u32;
        out[4..8].copy_from_slice(&fields_len.to_le_bytes());
        out[8..12].copy_from_slice(&(response.body.len() as u32).to_le_bytes());
        out.extend_from_slice(response.body.as_bytes());
        out.as_ptr()
    })
}
