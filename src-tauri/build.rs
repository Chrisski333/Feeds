//! Build script: lets Tauri generate the application context (configuration,
//! embedded frontend assets, permission manifests) at compile time.
fn main() {
    tauri_build::build()
}
