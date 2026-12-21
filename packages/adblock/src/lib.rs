//! Brave's adblock-rust engine behind a plain C ABI, built for
//! wasm32-unknown-unknown. Firefox loads the .wasm from JavaScript
//! (AdBlock.sys.mjs); nothing here touches Firefox itself.
//!
//! Memory convention: JS calls `alloc(len)`, copies bytes in, passes
//! (pointer, length) pairs to the functions below, then calls `dealloc`.
//! Functions that return data put it in an internal buffer: JS reads it from
//! `out_ptr()` for the length that the function returned.

use adblock::lists::{FilterSet, ParseOptions};
use adblock::request::Request;
use adblock::resources::Resource;
use adblock::Engine;
use std::cell::RefCell;
use std::collections::HashSet;

#[derive(Default)]
struct State {
    set: Option<FilterSet>,
    engine: Option<Engine>,
    out: Vec<u8>,
}

thread_local! {
    static STATE: RefCell<State> = RefCell::new(State::default());
}

unsafe fn text<'a>(ptr: *const u8, len: usize) -> Option<&'a str> {
    std::str::from_utf8(std::slice::from_raw_parts(ptr, len)).ok()
}

#[no_mangle]
pub extern "C" fn alloc(len: usize) -> *mut u8 {
    let mut buf = Vec::<u8>::with_capacity(len.max(1));
    let ptr = buf.as_mut_ptr();
    std::mem::forget(buf);
    ptr
}

/// # Safety
/// `ptr` must come from `alloc(len)` with the same `len`.
#[no_mangle]
pub unsafe extern "C" fn dealloc(ptr: *mut u8, len: usize) {
    drop(Vec::from_raw_parts(ptr, 0, len.max(1)));
}

/// Pointer to the buffer that the last data-returning call filled.
#[no_mangle]
pub extern "C" fn out_ptr() -> *const u8 {
    STATE.with(|s| s.borrow().out.as_ptr())
}

/// Starts a new, empty set of filter lists.
#[no_mangle]
pub extern "C" fn set_begin() {
    STATE.with(|s| s.borrow_mut().set = Some(FilterSet::new(false)));
}

/// Adds one filter list (text) to the set. 0 = ok, -1 = bad input.
///
/// # Safety
/// `ptr`/`len` must describe memory obtained from `alloc`.
#[no_mangle]
pub unsafe extern "C" fn set_add(ptr: *const u8, len: usize) -> i32 {
    let Some(list) = text(ptr, len) else { return -1 };
    STATE.with(|s| match s.borrow_mut().set.as_mut() {
        Some(set) => {
            set.add_filter_list(list.to_string(), ParseOptions::default());
            0
        }
        None => -1,
    })
}

/// Builds the engine from the lists added since `set_begin`. 0 = ok.
#[no_mangle]
pub extern "C" fn set_finish() -> i32 {
    STATE.with(|s| {
        let mut s = s.borrow_mut();
        match s.set.take() {
            Some(set) => {
                s.engine = Some(Engine::new_with_filter_set(set));
                0
            }
            None => -1,
        }
    })
}

/// Serializes the engine for fast reloading. Returns the length (data at
/// `out_ptr()`), or -1 without an engine.
#[no_mangle]
pub extern "C" fn serialize() -> i32 {
    STATE.with(|s| {
        let mut s = s.borrow_mut();
        let Some(bytes) = s.engine.as_ref().map(|e| e.serialize()) else {
            return -1;
        };
        s.out = bytes;
        s.out.len() as i32
    })
}

/// Loads an engine written by `serialize`. 0 = ok, -1 = rejected.
///
/// # Safety
/// `ptr`/`len` must describe memory obtained from `alloc`.
#[no_mangle]
pub unsafe extern "C" fn deserialize(ptr: *const u8, len: usize) -> i32 {
    let data = std::slice::from_raw_parts(ptr, len);
    let mut engine = Engine::default();
    if engine.deserialize(data).is_err() {
        return -1;
    }
    STATE.with(|s| s.borrow_mut().engine = Some(engine));
    0
}

/// 0 = let it load, 1 = block it. `request_type` is an adblock type name
/// ("script", "image", "xmlhttprequest", ...).
///
/// # Safety
/// All pointer/length pairs must describe memory obtained from `alloc`.
#[no_mangle]
pub unsafe extern "C" fn check(
    url_ptr: *const u8,
    url_len: usize,
    source_ptr: *const u8,
    source_len: usize,
    type_ptr: *const u8,
    type_len: usize,
) -> i32 {
    let (Some(url), Some(source), Some(kind)) = (
        text(url_ptr, url_len),
        text(source_ptr, source_len),
        text(type_ptr, type_len),
    ) else {
        return 0;
    };
    let Ok(request) = Request::new(url, source, kind, "") else {
        return 0;
    };
    STATE.with(|s| match s.borrow().engine.as_ref() {
        Some(engine) => engine.check_network_request(&request).should_block() as i32,
        None => 0,
    })
}

/// Loads the redirect stubs and scriptlets (a JSON array of adblock-rust
/// `Resource`s, see resources/) into the current engine. They are not part of
/// the serialized engine, so call this after `set_finish` and `deserialize`.
/// 0 = ok, -1 = bad input or no engine.
///
/// # Safety
/// `ptr`/`len` must describe memory obtained from `alloc`.
#[no_mangle]
pub unsafe extern "C" fn use_resources(ptr: *const u8, len: usize) -> i32 {
    let Ok(resources) =
        serde_json::from_slice::<Vec<Resource>>(std::slice::from_raw_parts(ptr, len))
    else {
        return -1;
    };
    STATE.with(|s| match s.borrow_mut().engine.as_mut() {
        Some(engine) => {
            engine.use_resources(resources);
            0
        }
        None => -1,
    })
}

/// Like `check`, but also reports what to do instead of blocking:
/// 0 = let it load, 1 = block it, 2 = load this data: URL instead (a stub,
/// at `out_ptr()`, length in the value `out_len()`), 3 = load this rewritten
/// address instead (parameters removed, same place).
///
/// # Safety
/// All pointer/length pairs must describe memory obtained from `alloc`.
#[no_mangle]
pub unsafe extern "C" fn check_ex(
    url_ptr: *const u8,
    url_len: usize,
    source_ptr: *const u8,
    source_len: usize,
    type_ptr: *const u8,
    type_len: usize,
) -> i32 {
    let (Some(url), Some(source), Some(kind)) = (
        text(url_ptr, url_len),
        text(source_ptr, source_len),
        text(type_ptr, type_len),
    ) else {
        return 0;
    };
    let Ok(request) = Request::new(url, source, kind, "") else {
        return 0;
    };
    STATE.with(|s| {
        let mut s = s.borrow_mut();
        let Some(result) = s.engine.as_ref().map(|e| e.check_network_request(&request)) else {
            return 0;
        };
        if result.should_block() {
            return match result.redirect {
                Some(stub) => {
                    s.out = stub.into_bytes();
                    2
                }
                None => 1,
            };
        }
        match result.rewritten_url {
            Some(rewritten) => {
                s.out = rewritten.into_bytes();
                3
            }
            None => 0,
        }
    })
}

/// Extra Content-Security-Policy directives (`$csp` rules) for a page or a
/// frame: `request_type` is "document" or "subdocument". Returns the length of
/// the policy text at `out_ptr()`, 0 when no rule applies, -1 on bad input.
///
/// # Safety
/// All pointer/length pairs must describe memory obtained from `alloc`.
#[no_mangle]
pub unsafe extern "C" fn csp(
    url_ptr: *const u8,
    url_len: usize,
    source_ptr: *const u8,
    source_len: usize,
    type_ptr: *const u8,
    type_len: usize,
) -> i32 {
    let (Some(url), Some(source), Some(kind)) = (
        text(url_ptr, url_len),
        text(source_ptr, source_len),
        text(type_ptr, type_len),
    ) else {
        return -1;
    };
    let Ok(request) = Request::new(url, source, kind, "") else {
        return -1;
    };
    STATE.with(|s| {
        let mut s = s.borrow_mut();
        let Some(directives) = s
            .engine
            .as_ref()
            .and_then(|e| e.get_csp_directives(&request))
        else {
            return 0;
        };
        s.out = directives.into_bytes();
        s.out.len() as i32
    })
}

/// Length of the data that the last call put at `out_ptr()`.
#[no_mangle]
pub extern "C" fn out_len() -> usize {
    STATE.with(|s| s.borrow().out.len())
}

/// Cosmetic filters for a page, as JSON at `out_ptr()`: returns its length.
///
/// # Safety
/// `ptr`/`len` must describe memory obtained from `alloc`.
#[no_mangle]
pub unsafe extern "C" fn cosmetic(ptr: *const u8, len: usize) -> i32 {
    let Some(url) = text(ptr, len) else { return -1 };
    STATE.with(|s| {
        let mut s = s.borrow_mut();
        let Some(res) = s.engine.as_ref().map(|e| e.url_cosmetic_resources(url)) else {
            return -1;
        };
        match serde_json::to_vec(&res) {
            Ok(json) => {
                s.out = json;
                s.out.len() as i32
            }
            Err(_) => -1,
        }
    })
}

/// Generic element hiding rules for the class names and ids found on a page.
/// Each argument is a list with one entry per line (class names without the
/// dot, ids without the hash, and the `exceptions` that `url_cosmetic_resources`
/// returned for the page). The JSON array of CSS selectors is at `out_ptr()`;
/// returns its length.
///
/// # Safety
/// All pointer/length pairs must describe memory obtained from `alloc`.
#[no_mangle]
pub unsafe extern "C" fn hidden_selectors(
    classes_ptr: *const u8,
    classes_len: usize,
    ids_ptr: *const u8,
    ids_len: usize,
    exceptions_ptr: *const u8,
    exceptions_len: usize,
) -> i32 {
    let (Some(classes), Some(ids), Some(exceptions)) = (
        text(classes_ptr, classes_len),
        text(ids_ptr, ids_len),
        text(exceptions_ptr, exceptions_len),
    ) else {
        return -1;
    };
    let exceptions: HashSet<String> = exceptions
        .lines()
        .filter(|l| !l.is_empty())
        .map(String::from)
        .collect();
    let classes: Vec<&str> = classes.lines().filter(|l| !l.is_empty()).collect();
    let ids: Vec<&str> = ids.lines().filter(|l| !l.is_empty()).collect();
    STATE.with(|s| {
        let mut s = s.borrow_mut();
        let Some(selectors) = s
            .engine
            .as_ref()
            .map(|e| e.hidden_class_id_selectors(classes, ids, &exceptions))
        else {
            return -1;
        };
        match serde_json::to_vec(&selectors) {
            Ok(json) => {
                s.out = json;
                s.out.len() as i32
            }
            Err(_) => -1,
        }
    })
}
