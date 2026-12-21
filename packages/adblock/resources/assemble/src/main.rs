//! usage: assemble-resources <ubo dir> <output.json>
#![allow(deprecated)]

use adblock::resources::resource_assembler::{
    assemble_scriptlet_resources, assemble_web_accessible_resources,
};
use std::path::Path;

fn main() {
    let mut args = std::env::args().skip(1);
    let ubo = args.next().expect("uBlock Origin files directory");
    let out = args.next().expect("output file");
    let ubo = Path::new(&ubo);

    let mut resources = assemble_web_accessible_resources(
        &ubo.join("web_accessible_resources"),
        &ubo.join("redirect-resources.js"),
    );
    let redirects = resources.len();
    resources.extend(assemble_scriptlet_resources(&ubo.join("scriptlets.js")));
    println!("{redirects} redirect resources, {} scriptlets", resources.len() - redirects);

    std::fs::write(&out, serde_json::to_vec(&resources).unwrap()).expect("write output");
    println!("wrote {out}");
}
