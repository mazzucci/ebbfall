// The map survey uses geometry exposed only by the staged sim's map patch.
fn main() {
    println!("cargo::rerun-if-changed=build.rs");
    println!("cargo::rerun-if-env-changed=EBBFALL_LAB_MAP_BUILD");
    println!("cargo::rustc-check-cfg=cfg(lab_maps)");
    if std::env::var_os("EBBFALL_LAB_MAP_BUILD").is_some() {
        println!("cargo::rustc-cfg=lab_maps");
    }
}
