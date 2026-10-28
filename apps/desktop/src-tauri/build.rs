const COMMANDS: &[&str] = &[
    "secret_get",
    "secret_set",
    "secret_delete",
    "push_register",
    "push_unregister",
    "push_endpoint",
    "set_badge",
];

fn main() {
    println!("cargo:rerun-if-env-changed=CF_DESKTOP_UPDATE_URL");
    println!("cargo:rerun-if-env-changed=CF_DESKTOP_UPDATE_PUBKEY");
    // Mit App-Manifest braucht jeder eigene Befehl eine Freigabe in capabilities/ (sonst wären alle offen)
    tauri_build::try_build(
        tauri_build::Attributes::new()
            .app_manifest(tauri_build::AppManifest::new().commands(COMMANDS)),
    )
    .expect("tauri-build");
}
