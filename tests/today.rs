//! What comes next on the start page (core's Today), on both shapes:
//! the person's timed events of the next day not yet over, by start, with
//! how many are invited and where; not all-day ones, not what is over.

mod common;

use std::sync::Arc;

use ortus_core::auth::accounts::Role;
use ortus_core::instance::testing_auth::signed_in;
use rust_web_server::test_client::TestClient;
use serde_json::{json, Value};

const H: i64 = 3_600_000;

fn call<A: rust_web_server::application::Application>(
    client: &TestClient<A>,
    token: &str,
    method: &str,
    path: &str,
    body: Option<Value>,
) -> (i16, Value) {
    let url = format!("/api/v1{path}");
    let mut r = match method {
        "GET" => client.get(&url),
        "POST" => client.post(&url),
        "PUT" => client.put(&url),
        "PATCH" => client.patch(&url),
        _ => client.delete(&url),
    };
    r = r
        .header("Authorization", &format!("Bearer {token}"))
        .header("X-Requested-With", "ortus");
    if let Some(b) = body {
        r = r
            .header("Content-Type", "application/json")
            .body_text(&b.to_string());
    }
    let response = r.send();
    (
        response.status(),
        serde_json::from_str(response.body_text()).unwrap_or(Value::Null),
    )
}

#[test]
fn today_lists_what_comes_next() {
    for (name, instance, _keep) in common::installations() {
        let olena = signed_in(&instance, "olena@ministry.example", Role::Member);
        signed_in(&instance, "marek@ministry.example", Role::Member);
        signed_in(&instance, "ana@ministry.example", Role::Member);
        let client = TestClient::new(ortus_core::app(Arc::clone(&instance)));
        // Whole minutes, so stored times compare.
        let now = ortus_core::program::now_ms() / 60_000 * 60_000;
        for event in [
            json!({"summary": "Client review", "start": now + H, "end": now + H + 45 * 60_000, "attendees": ["marek@ministry.example", "ana@ministry.example"], "location": "Library, room 2"}),
            json!({"summary": "Design sync", "start": now + 3 * H, "end": now + 4 * H}),
            json!({"summary": "Over already", "start": now - 3 * H, "end": now - 2 * H}),
            json!({"summary": "Next week", "start": now + 7 * 24 * H, "end": now + 7 * 24 * H + H}),
        ] {
            let (status, made) = call(&client, &olena, "POST", "/calendar/events", Some(event));
            assert_eq!(200, status, "{name}: {made}");
        }
        let (status, today) = call(&client, &olena, "GET", "/today", None);
        assert_eq!(200, status, "{name}: {today}");
        let titles: Vec<&str> = today["next"]
            .as_array()
            .unwrap()
            .iter()
            .map(|n| n["title"].as_str().unwrap())
            .collect();
        assert_eq!(
            vec!["Client review", "Design sync"],
            titles,
            "{name}: {today}"
        );
        let first = &today["next"][0];
        assert_eq!(json!(now + H), first["start"], "{name}");
        assert_eq!(json!(3), first["people"], "two invited and Olena: {today}");
        assert_eq!(json!("Library, room 2"), first["place"], "{name}: {today}");
        assert!(
            first["path"]
                .as_str()
                .unwrap()
                .starts_with("/calendar?event="),
            "{today}"
        );
    }
}
