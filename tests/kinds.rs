//! Event kinds, an event's own call room, reminders and focus time, on
//! both shapes (Next UI calendar).

mod common;

use std::sync::{Arc, Mutex};

use ortus_core::app::{App, AppInfo, Group};
use ortus_core::auth::accounts::Role;
use ortus_core::instance::{testing_auth::signed_in, Instance};
use ortus_core::interfaces::{Chat, ItemRef};
use ortus_core::runtime::block_on;
use ortus_core::services::Services;
use ortus_core::storage::BoxFuture;
use rust_web_server::test_client::TestClient;
use serde_json::{json, Value};

const H: i64 = 3_600_000;

/// A chat that only makes rooms, and remembers who was put in them.
#[derive(Default)]
struct Rooms(Mutex<Vec<(String, String, Vec<String>)>>);

impl Chat for Rooms {
    fn post<'a>(
        &'a self,
        _: &'a str,
        _: &'a str,
        _: &'a str,
    ) -> BoxFuture<'a, Result<ItemRef, String>> {
        Box::pin(async { Err("no".to_string()) })
    }
    fn create_room<'a>(
        &'a self,
        user: &'a str,
        name: &'a str,
        members: &'a [String],
    ) -> BoxFuture<'a, Result<String, String>> {
        self.0
            .lock()
            .unwrap()
            .push((user.to_string(), name.to_string(), members.to_vec()));
        Box::pin(async { Ok("c-room1".to_string()) })
    }
}

struct FakeChat(Arc<Rooms>);

impl App for FakeChat {
    fn info(&self) -> AppInfo {
        AppInfo {
            id: "chat",
            group: Group::Communicate,
            path: "/chat",
            order: 1,
        }
    }
    fn provide(&self, _: &Arc<Instance>, services: &Services) {
        services.provide::<dyn Chat>("chat", Arc::clone(&self.0) as Arc<dyn Chat>);
    }
}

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
fn kinds_calls_reminders_and_focus() {
    for (name, base, _keep) in common::installations() {
        let rooms = Arc::new(Rooms::default());
        let mut apps = ortus_calendar::apps();
        apps.push(Arc::new(FakeChat(Arc::clone(&rooms))));
        let instance = ortus_core::instance::testing_store::instance(Arc::clone(&base.store), apps);
        for app in instance.apps.clone() {
            app.provide(&instance, &instance.services);
        }
        let olena = signed_in(&instance, "olena@ministry.example", Role::Member);
        signed_in(&instance, "marek@ministry.example", Role::Member);
        let client = TestClient::new(ortus_core::app(Arc::clone(&instance)));
        let now = ortus_core::program::now_ms() / 60_000 * 60_000;

        // A meeting with its own call: a private room of the people invited.
        let (status, review) = call(
            &client,
            &olena,
            "POST",
            "/calendar/events",
            Some(
                json!({"summary": "Client review", "start": now + 3 * H, "end": now + 4 * H, "attendees": ["marek@ministry.example"], "call": true, "remind": 15}),
            ),
        );
        assert_eq!(200, status, "{name}: {review}");
        assert_eq!(json!("meeting"), review["kind"]);
        assert_eq!(
            json!("/calls?room=c-room1"),
            review["call"],
            "{name}: {review}"
        );
        assert_eq!(json!(15), review["remind"]);
        let made = rooms.0.lock().unwrap().clone();
        assert_eq!(1, made.len());
        assert_eq!("Client review", made[0].1);
        assert_eq!(1, made[0].2.len(), "Marek is in it");
        // A change that says nothing of them keeps the call and the reminder.
        let id = review["id"].as_str().unwrap().to_string();
        let (_, changed) = call(
            &client,
            &olena,
            "PUT",
            &format!("/calendar/events/{id}"),
            Some(
                json!({"summary": "Client review, library", "start": now + 3 * H, "end": now + 4 * H, "attendees": ["marek@ministry.example"]}),
            ),
        );
        assert_eq!(
            json!("/calls?room=c-room1"),
            changed["call"],
            "{name}: {changed}"
        );
        assert_eq!(json!(15), changed["remind"], "{name}: {changed}");
        // Null takes the reminder away.
        let (_, cleared) = call(
            &client,
            &olena,
            "PUT",
            &format!("/calendar/events/{id}"),
            Some(
                json!({"summary": "Client review, library", "start": now + 3 * H, "end": now + 4 * H, "attendees": ["marek@ministry.example"], "remind": null}),
            ),
        );
        assert!(cleared["remind"].is_null(), "{name}: {cleared}");
        // Today's Next joins its call.
        let (_, today) = call(&client, &olena, "GET", "/today", None);
        assert_eq!(
            json!("/calls?room=c-room1"),
            today["next"][0]["call"],
            "{name}: {today}"
        );

        // Kinds: a deadline; a wrong kind is refused.
        let (_, deadline) = call(
            &client,
            &olena,
            "POST",
            "/calendar/events",
            Some(
                json!({"summary": "Competition deadline", "start": now + 5 * H, "end": now + 5 * H + 60_000, "kind": "deadline"}),
            ),
        );
        assert_eq!(json!("deadline"), deadline["kind"], "{name}: {deadline}");
        let (status, _) = call(
            &client,
            &olena,
            "POST",
            "/calendar/events",
            Some(json!({"summary": "x", "start": now, "end": now + H, "kind": "party"})),
        );
        assert_eq!(400, status);

        // A reminder five minutes before an event that starts in five
        // minutes: sent once.
        call(
            &client,
            &olena,
            "POST",
            "/calendar/events",
            Some(
                json!({"summary": "Stand-up", "start": now + 5 * 60_000, "end": now + 20 * 60_000, "remind": 5}),
            ),
        );
        block_on(ortus_calendar::schedule::remind(&instance)).unwrap();
        block_on(ortus_calendar::schedule::remind(&instance)).unwrap();
        let (_, notes) = call(&client, &olena, "GET", "/notifications", None);
        let reminders: Vec<&Value> = notes["items"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|n| n["key"] == "reminder")
            .collect();
        assert_eq!(1, reminders.len(), "{name}: {notes}");
        assert_eq!(json!("Stand-up"), reminders[0]["args"]["what"]);

        // Focus time now holds what comes in it.
        let (_, focus) = call(
            &client,
            &olena,
            "POST",
            "/calendar/events",
            Some(json!({"summary": "Focus", "start": now - H, "end": now + H, "kind": "focus"})),
        );
        assert_eq!(json!(true), focus["focus"], "{name}: {focus}");
        let me = block_on(ortus_core::auth::accounts::by_email(
            instance.store.as_ref(),
            "olena@ministry.example",
        ))
        .unwrap()
        .unwrap()
        .id;
        assert_eq!(
            Some((now - H, now + H)),
            block_on(ortus_core::notify::focus_now(&instance, &me, now)),
            "{name}"
        );
    }
}
