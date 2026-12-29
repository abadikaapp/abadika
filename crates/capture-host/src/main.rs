#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    let origin = std::env::args().nth(1).unwrap_or_default();
    let result = match abadika_archive::data_root() {
        Ok(root) => abadika_capture_host::serve_one(
            std::io::stdin().lock(),
            std::io::stdout().lock(),
            &root,
            &origin,
        ),
        Err(error) => abadika_capture_host::write_response(
            std::io::stdout().lock(),
            &serde_json::json!({"ok":false,"error":abadika_capture_host::public_error(&error)}),
        ),
    };
    if let Err(error) = result {
        eprintln!("Abadika native host: {error}");
        std::process::exit(1);
    }
}
