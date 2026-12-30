fn main() {
    // Direct Cargo builds skip the Tauri CLI's beforeBuildCommand.
    #[cfg(feature = "custom-protocol")]
    {
        println!("cargo:rerun-if-changed=../dist");
        assert!(
            std::path::Path::new("../dist/index.html").is_file(),
            "Missing dist/index.html. Run npm run build in the project root first."
        );
    }
    println!("cargo:rerun-if-changed=../sidecar_bridge.py");
    tauri_build::build()
}
