mod app_updater;
mod config;
mod daemon;
mod engine_updater;
mod file_dialog;
mod ipc;
mod rclone_mgr;
mod rclone_rc;
mod sync_mgr;
mod theme;
mod ui_app;
mod win_tray;
mod window;
mod winfsp;

pub fn run() {
    let args: Vec<String> = std::env::args().collect();

    if args.iter().any(|a| a == "--shutdown-running") {
        daemon::shutdown_running_instance();
        return;
    }

    if args.iter().any(|a| a == "--ui") {
        let port = find_arg(&args, "--ipc-port")
            .and_then(|v| v.parse::<u16>().ok())
            .unwrap_or(0);
        let token = find_arg(&args, "--ipc-token").unwrap_or_default();
        let tab = find_arg(&args, "--tab");
        let auto_check = args.iter().any(|a| a == "--auto-check-update");
        ui_app::run_ui(port, token, tab, auto_check);
        return;
    }

    let minimized = args.iter().any(|a| a == "--minimized");
    daemon::run_daemon(minimized);
}

fn find_arg(args: &[String], flag: &str) -> Option<String> {
    args.windows(2).find(|w| w[0] == flag).map(|w| w[1].clone())
}
