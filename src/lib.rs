//! Calendar and contacts: CalDAV, CardDAV, invitations, free and busy, the directory.
//!
//! An Ortus app crate: it depends on `ortus-core` only and hands its apps
//! to a program through [`apps`].

pub mod api;
pub mod contacts;
pub mod dav;
pub mod index;
pub mod listener;
pub mod people_api;
pub mod polls;
pub mod restore;
pub mod schedule;
pub mod store;

use std::borrow::Cow;
use std::sync::Arc;

use ortus_core::app::{App, AppInfo, Group};
use ortus_core::storage::Migration;

/// The built web client (web/dist): one bundle for both apps.
#[derive(rust_embed::RustEmbed)]
#[folder = "web/dist"]
struct Web;

/// The calendar app.
pub struct Calendar;

impl App for Calendar {
    fn info(&self) -> AppInfo {
        AppInfo {
            id: "calendar",
            group: Group::Organise,
            path: "/calendar",
            order: 1,
        }
    }

    fn routes(&self) -> Vec<ortus_core::api::Route> {
        let mut all = api::routes();
        all.extend(polls::routes());
        all
    }

    fn migrations(&self) -> &'static [Migration] {
        store::MIGRATIONS
    }

    fn today<'a>(
        &'a self,
        instance: &'a ortus_core::instance::Instance,
        user: &'a str,
        now: i64,
    ) -> ortus_core::storage::BoxFuture<'a, Result<ortus_core::today::Today, String>> {
        Box::pin(schedule::today(instance, user, now))
    }

    fn dav(&self) -> Option<ortus_core::dav::DavHandler> {
        Some(dav::calendar)
    }

    fn periodic(&self) -> Vec<(&'static str, i64)> {
        // At most once a minute (the core runs nothing more often).
        vec![(schedule::REMIND_JOB, 60_000)]
    }

    fn outside_jobs(
        &self,
        instance: &Arc<ortus_core::instance::Instance>,
    ) -> Vec<ortus_core::app::OutsideJobKind> {
        let instance = Arc::clone(instance);
        vec![ortus_core::app::OutsideJobKind {
            kind: schedule::REMIND_JOB.into(),
            handler: Box::new(move |_| {
                let instance = Arc::clone(&instance);
                Box::pin(async move { schedule::remind(&instance).await })
            }),
        }]
    }

    fn well_known(&self) -> Vec<(&'static str, &'static str)> {
        vec![("caldav", "/dav/calendar/")]
    }

    fn provide(
        &self,
        instance: &Arc<ortus_core::instance::Instance>,
        services: &ortus_core::services::Services,
    ) {
        let service: Arc<dyn ortus_core::interfaces::Calendar> = Arc::new(schedule::Service {
            instance: Arc::downgrade(instance),
        });
        services.provide("calendar", service);
    }

    fn role_tasks(&self) -> Vec<ortus_core::app::RoleTask> {
        // CalDAV and CardDAV on their own port: see listener.rs.
        vec![ortus_core::app::RoleTask {
            role: ortus_core::config::Role::Web,
            name: "dav",
            run: listener::run,
        }]
    }

    fn hosted_tasks(&self) -> Vec<ortus_core::app::HostedTask> {
        vec![ortus_core::app::HostedTask {
            role: ortus_core::config::Role::Web,
            name: "dav",
            run: listener::run_hosted,
        }]
    }

    fn web_file(&self, path: &str) -> Option<Cow<'static, [u8]>> {
        Web::get(path).map(|file| file.data)
    }

    fn restorable(&self) -> &'static [&'static str] {
        &["calendar"]
    }

    fn restore_choices<'a>(
        &'a self,
        point: &'a ortus_core::points::Snapshot,
        user: &'a str,
        _what: &'a str,
    ) -> ortus_core::storage::BoxFuture<'a, Result<Vec<(String, String)>, String>> {
        Box::pin(restore::choices(point, user))
    }

    fn restore<'a>(
        &'a self,
        instance: &'a Arc<ortus_core::instance::Instance>,
        point: &'a ortus_core::points::Snapshot,
        user: &'a str,
        _what: &'a str,
        id: &'a str,
        into: &'a str,
    ) -> ortus_core::storage::BoxFuture<'a, Result<String, String>> {
        Box::pin(restore::calendar(instance, point, user, id, into))
    }
}

/// The people app.
pub struct People;

impl App for People {
    fn info(&self) -> AppInfo {
        AppInfo {
            id: "people",
            group: Group::Organise,
            path: "/people",
            order: 3,
        }
    }

    fn routes(&self) -> Vec<ortus_core::api::Route> {
        people_api::routes()
    }

    fn migrations(&self) -> &'static [Migration] {
        contacts::MIGRATIONS
    }

    fn dav(&self) -> Option<ortus_core::dav::DavHandler> {
        Some(dav::people)
    }

    fn well_known(&self) -> Vec<(&'static str, &'static str)> {
        vec![("carddav", "/dav/people/")]
    }

    // The client is shared with the calendar; its card on the start page
    // (today.js) is the calendar's, not this app's.
    fn web_file(&self, path: &str) -> Option<Cow<'static, [u8]>> {
        if path == "today.js" {
            return None;
        }
        Web::get(path).map(|file| file.data)
    }
}

/// The apps of this crate, for a program to run.
pub fn apps() -> Vec<Arc<dyn App>> {
    vec![Arc::new(Calendar), Arc::new(People)]
}
