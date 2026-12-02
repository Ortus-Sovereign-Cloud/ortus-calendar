//! Hosted Ortus: one CalDAV and CardDAV listener for every workspace. A
//! request's host names its workspace; one workspace's credentials are
//! nothing in another, and a host that names none is not found.

use std::sync::Arc;

use ortus_core::auth::accounts::Role;
use ortus_core::config::Config;
use ortus_core::hosted::{Settings, Workspaces};
use ortus_core::instance::testing_auth::signed_in;

#[test]
fn one_dav_listener_serves_each_workspace_at_its_own_host() {
    let root = std::env::temp_dir().join(format!(
        "ortus-calendar-hosted-{}",
        ortus_core::auth::random_hex(6)
    ));
    let dir = root.to_string_lossy().to_string();
    let base = Config::load(None, &|name| match name {
        "ORTUS_DATA_DIR" => Some(dir.clone()),
        "ORTUS_APPS_OFF" => Some("none".into()),
        _ => None,
    })
    .unwrap();
    let settings = Settings {
        root: root.clone(),
        domain: "ortus.test".into(),
        scheme: "http".into(),
    };
    let runtime = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
        .unwrap();
    let workspaces = runtime
        .block_on(Workspaces::new(base, settings, ortus_calendar::apps()))
        .unwrap();
    let (_, alpha) = runtime.block_on(workspaces.create("alpha", 0)).unwrap();
    let (_, beta) = runtime.block_on(workspaces.create("beta", 0)).unwrap();
    let token = signed_in(&alpha, "olena@alpha.ortus.test", Role::Member);
    signed_in(&beta, "olena@beta.ortus.test", Role::Member);

    runtime.block_on(async move {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let (_tx, mut stop) = tokio::sync::watch::channel(false);
        let finder: Arc<dyn ortus_core::app::Finder> = Arc::clone(&workspaces) as _;
        tokio::spawn(async move {
            ortus_calendar::listener::serve_target(
                ortus_calendar::listener::Target::Many(finder),
                listener,
                &mut stop,
                None,
            )
            .await
        });
        let status = |host: &'static str| {
            let token = token.clone();
            async move {
                let mut socket = tokio::net::TcpStream::connect(address).await.unwrap();
                socket
                    .write_all(
                        format!(
                            "PROPFIND /dav/calendar/ HTTP/1.1\r\nHost: {host}\r\nAuthorization: Bearer {token}\r\nDepth: 0\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                        )
                        .as_bytes(),
                    )
                    .await
                    .unwrap();
                let mut answer = Vec::new();
                socket.read_to_end(&mut answer).await.unwrap();
                let text = String::from_utf8_lossy(&answer).into_owned();
                text.split(' ').nth(1).unwrap_or_default().to_string()
            }
        };
        assert_eq!("207", status("alpha.ortus.test").await, "its own workspace");
        assert_eq!("207", status("Alpha.Ortus.Test:8443").await, "with the port");
        assert_eq!("401", status("beta.ortus.test").await, "alpha's session is nothing in beta");
        assert_eq!("404", status("gamma.ortus.test").await, "no such workspace");
        assert_eq!("404", status("evil.example").await);
    });
    drop((alpha, beta));
    std::fs::remove_dir_all(&root).ok();
}
