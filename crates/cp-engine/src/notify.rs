//! Native desktop notifications (Windows toast notifications via notify-rust).

pub fn show(title: String, body: String) {
    // Toast delivery talks to the OS notification service; keep it off the engine thread.
    tokio::task::spawn_blocking(move || {
        if let Err(e) = notify_rust::Notification::new()
            .appname("Craft Pilot")
            .summary(&title)
            .body(&body)
            .show()
        {
            tracing::warn!("notification failed: {e}");
        }
    });
}
