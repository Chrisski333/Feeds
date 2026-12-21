//! Desktop entry point of AUTEVICO Mediaverse Feeds.
//!
//! All the actual work happens in the library crate (`src/lib.rs`), which is
//! shared with the Android and iOS builds; mobile platforms call
//! [`mediaverse_feeds_lib::run`] through the generated native project instead.

// Do not open an extra console window next to the app on Windows release builds.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    mediaverse_feeds_lib::run();
}
