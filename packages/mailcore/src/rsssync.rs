//! The RSS account: fetching its feeds in the background, keeping the items in the local
//! mail cache (folder "rss") and announcing new ones like new mail.
use std::{
    collections::HashSet,
    time::{SystemTime, UNIX_EPOCH},
};

use serde_json::{json, Value};

use crate::{
    cache::{FeedRow, NewMsg},
    html_mail, http,
    rpc::Engine,
    rss,
};
use std::sync::Arc;

/// A feed is fetched again when it was last checked this long ago (a manual refresh ignores it): its own number of
/// minutes, or the default from Settings ("rss_default_mins", 15 unless the person changed it).
const DEFAULT_MINS: i64 = 15;
/// Items kept per feed (newest first).
const KEEP_PER_FEED: usize = 300;
/// At most this many separate "new item" notifications per fetch; more become one summary.
const MAX_EVENTS: usize = 5;

fn now() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0)
}

fn ok(v: Value) -> Value {
    json!({ "ok": true, "result": v })
}

fn err(m: &str) -> Value {
    json!({ "ok": false, "error": m })
}

/// The `every` parameter: missing or 0 = the default (0), else 1 to 1440 minutes. None when it is something else.
fn every_param(params: &Value) -> Option<i64> {
    match params.get("every") {
        None | Some(Value::Null) => Some(0),
        Some(v) => v.as_i64().filter(|n| *n == 0 || (1..=1440).contains(n)),
    }
}

/// The `limit` parameter: missing or 0 = no limit (0), else 1 to 100 items. None when it is something else.
fn limit_param(params: &Value) -> Option<i64> {
    match params.get("limit") {
        None | Some(Value::Null) => Some(0),
        Some(v) => v.as_i64().filter(|n| *n == 0 || (1..=100).contains(n)),
    }
}

fn feed_json(f: &FeedRow, unread: u32) -> Value {
    json!({ "id": f.id, "account_id": f.account_id, "url": f.url, "title": f.title, "last_ok": f.last_ok, "last_check": f.last_check, "error": f.error, "every": f.every, "limit": f.limit, "unread": unread })
}

impl Engine {
    pub(crate) fn is_rss(&self, account_id: &str) -> bool {
        self.store.lock().unwrap().list().iter().any(|a| a.id == account_id && a.provider == "rss")
    }

    /// The default minutes between fetches (the person's setting, 1 minute to 24 hours).
    fn rss_default_mins(&self) -> i64 {
        self.settings.lock().unwrap()["rss_default_mins"].as_i64().unwrap_or(DEFAULT_MINS).clamp(1, 1440)
    }

    /// Seconds between fetches of one feed: its own minutes, or the default.
    fn feed_interval(&self, f: &FeedRow) -> i64 {
        (if f.every > 0 { f.every.clamp(1, 1440) } else { self.rss_default_mins() }) * 60
    }

    /// The one RSS account. The person no longer sees RSS accounts (feeds are just a list); the engine keeps a single
    /// hidden one that owns the feeds and items, created on first use. Older versions could leave several: they are
    /// merged into the first one here.
    pub(crate) fn rss_primary(&self) -> Result<String, String> {
        let mut store = self.store.lock().unwrap();
        let ids: Vec<String> = store.list().iter().filter(|a| a.provider == "rss").map(|a| a.id.clone()).collect();
        match ids.split_first() {
            None => store.add_or_replace("rss", "RSS", "-"),
            Some((first, rest)) => {
                for other in rest {
                    self.cache.move_feeds_account(other, first);
                    store.remove(other);
                }
                Ok(first.clone())
            }
        }
    }

    /// Fetches the feeds of an account in the background (`force`: also those checked recently).
    /// Same bookkeeping as a mail sync, so the page shows errors the same way.
    pub(crate) fn rss_start(self: &Arc<Self>, account_id: &str, force: bool) {
        let id = account_id.to_string();
        {
            let mut st = self.status.lock().unwrap();
            let e = st.entry(id.clone()).or_default();
            if e.syncing {
                e.again = true;
                return;
            }
            e.syncing = true;
        }
        let me = self.clone();
        std::thread::spawn(move || {
            let mut force = force;
            loop {
                let r = me.rss_refresh(&id, force);
                force = false;
                let mut st = me.status.lock().unwrap();
                let e = st.entry(id.clone()).or_default();
                match r {
                    Ok(()) => {
                        e.last_ok = Some(now());
                        e.error = None;
                    }
                    Err(m) => e.error = Some(m),
                }
                if e.again {
                    e.again = false;
                    continue;
                }
                e.syncing = false;
                break;
            }
        });
    }

    /// Fetches the feeds that are due (all when `force`). Ok when every fetched feed worked.
    pub(crate) fn rss_refresh(&self, account_id: &str, force: bool) -> Result<(), String> {
        let mut first_error: Option<String> = None;
        for f in self.cache.list_feeds(Some(account_id)) {
            if !force && now() - f.last_check < self.feed_interval(&f) {
                continue;
            }
            if let Err(e) = self.rss_pull(&f) {
                let name = if f.title.is_empty() { f.url.clone() } else { f.title.clone() };
                first_error.get_or_insert(format!("{name}: {e}"));
            }
        }
        first_error.map_or(Ok(()), Err)
    }

    fn rss_pull(&self, f: &FeedRow) -> Result<(), String> {
        let parsed = rss::fetch(&f.url).and_then(|b| rss::parse(&b));
        match parsed {
            Ok(p) => self.rss_store(f, &p),
            Err(e) => {
                self.cache.feed_result(f.id, None, Some(&e), now());
                Err(e)
            }
        }
    }

    /// Saves the items we do not have yet. New ones announce themselves like new mail,
    /// except the first time a feed is fetched (then everything would be "new").
    pub(crate) fn rss_store(&self, f: &FeedRow, p: &rss::Parsed) -> Result<(), String> {
        let first = f.last_ok == 0;
        let known: HashSet<u32> = self.cache.feed_known_uids(&f.account_id, &f.url).into_iter().collect();
        let title = if p.title.is_empty() { f.title.clone() } else { p.title.clone() };
        let shown = if title.is_empty() { f.url.clone() } else { title.clone() };
        let t = now();
        let mut fresh: Vec<(NewMsg, &rss::Item)> = vec![];
        let mut seen = HashSet::new();
        // newest first, and never more than we keep (older ones would only be added and pruned again on every fetch)
        let mut items: Vec<&rss::Item> = p.items.iter().collect();
        items.sort_by_key(|it| std::cmp::Reverse(it.ts.unwrap_or(t)));
        items.truncate(KEEP_PER_FEED);
        for it in items {
            let uid = rss::uid_for(&f.url, &it.guid);
            if known.contains(&uid) || !seen.insert(uid) {
                continue;
            }
            fresh.push((
                NewMsg {
                    uid,
                    from_name: shown.clone(),
                    from_addr: f.url.clone(),
                    message_id: it.link.clone(),
                    subject: it.title.clone(),
                    ts: it.ts.map(|x| x.min(t)).unwrap_or(t),
                    unread: true,
                    ..Default::default()
                },
                it,
            ));
        }
        // a limited feed lets only its own number of new items in per fetch (the newest); the rest wait for the next fetch
        if f.limit > 0 {
            fresh.truncate(f.limit as usize);
        }
        let msgs: Vec<NewMsg> = fresh.iter().map(|(m, _)| m.clone()).collect();
        self.cache.upsert(&f.account_id, "rss", &msgs)?;
        for (m, it) in &fresh {
            let _ = self.cache.set_body(&f.account_id, "rss", m.uid, &it.text, it.html.as_deref(), "[]");
        }
        if !first && !fresh.is_empty() {
            // newest first, so the notifications start with the latest item
            let mut order: Vec<&(NewMsg, &rss::Item)> = fresh.iter().collect();
            order.sort_by_key(|(m, _)| std::cmp::Reverse(m.ts));
            if order.len() <= MAX_EVENTS {
                for (m, _) in order.iter().rev() {
                    self.cache.add_event(&f.account_id, m.uid, &shown, &m.subject, t);
                }
            } else {
                self.cache.add_event(&f.account_id, order[0].0.uid, &shown, &format!("{} new items", order.len()), t);
            }
            self.cache.prune_events(t - 24 * 3600);
        }
        self.cache.prune_feed(&f.account_id, &f.url, KEEP_PER_FEED);
        self.cache.feed_result(f.id, Some(&title), None, t);
        Ok(())
    }

    /// Adds a feed from what the person typed: a feed address, or a website that advertises one.
    fn rss_add_feed(&self, account_id: &str, input: &str, every: i64, limit: i64) -> Result<Value, String> {
        let mut url = rss::normalize_url(input)?;
        let mut bytes = rss::fetch(&url).map_err(|e| format!("Could not load {url}: {e}"))?;
        let mut parsed = rss::parse(&bytes);
        if parsed.is_err() {
            // maybe a web page: look for the feed it points to
            let page = String::from_utf8_lossy(&bytes).to_string();
            if let Some(found) = rss::discover(&page, &url) {
                bytes = rss::fetch(&found).map_err(|e| format!("Could not load {found}: {e}"))?;
                parsed = rss::parse(&bytes);
                url = found;
            }
        }
        let parsed = parsed.map_err(|_| "That address is not an RSS or Atom feed, and the page does not point to one.".to_string())?;
        let id = self
            .cache
            .add_feed(account_id, &url, &parsed.title)?
            .ok_or_else(|| "That feed is already in the list.".to_string())?;
        self.cache.set_feed_options(id, every, limit);
        let f = self.cache.feed(id).ok_or("could not save the feed")?;
        self.rss_store(&f, &parsed)?;
        let f = self.cache.feed(id).unwrap_or(f);
        let unread = self.cache.feed_unread(account_id).get(&f.url).copied().unwrap_or(0);
        Ok(feed_json(&f, unread))
    }

    /// The first picture of an item that is more than a tracking pixel, as a data: URL.
    /// Pictures are kept in the picture cache, so each one is downloaded once.
    fn rss_thumb(&self, acct: &str, uid: u32) -> Option<String> {
        let html = self.cache.body(acct, "rss", uid)?.html?;
        for u in html_mail::remote_image_urls(&html, 4) {
            let got = match self.cache.get_image(&u) {
                Some(x) => Some(x),
                None => match http::fetch_image(&u, false) {
                    Ok((m, b)) => {
                        self.cache.put_image(&u, &m, &b);
                        Some((m, b))
                    }
                    Err(_) => None,
                },
            };
            if let Some((m, b)) = got {
                if b.len() >= 1500 {
                    return Some(http::to_data_url(&m, &b));
                }
            }
        }
        None
    }

    pub(crate) fn rss_handle(self: &Arc<Self>, method: &str, params: &Value) -> Value {
        let g = |k: &str| params.get(k).and_then(Value::as_str);
        match method {
            // -> the id of the hidden RSS account (created on first use). RSS accounts are gone for the person; this
            // is only for the page to know the id its items carry. Several accounts from an older version are merged.
            "rss_add_account" => match self.rss_primary() {
                Ok(id) => ok(json!(id)),
                Err(e) => err(&e),
            },
            // params: { account_id? } -> [{ id, account_id, url, title, last_ok, last_check, error, unread }]
            "rss_feeds" => {
                let acct = g("account_id");
                let mut unread = std::collections::HashMap::new();
                let feeds = self.cache.list_feeds(acct);
                for f in &feeds {
                    unread.entry(f.account_id.clone()).or_insert_with(|| self.cache.feed_unread(&f.account_id));
                }
                ok(json!(feeds.iter().map(|f| feed_json(f, unread.get(&f.account_id).and_then(|m| m.get(&f.url)).copied().unwrap_or(0))).collect::<Vec<_>>()))
            }
            // params: { url, every?, limit? }  every: minutes between fetches of this feed (1 to 1440; missing or 0 = the
            // default from Settings); limit: take in only this many new items per fetch (1 to 100; missing or 0 = no limit).
            // Waits for the first download, so a wrong address is reported at once.
            "rss_add" => {
                let Some(url) = g("url") else { return err("url is required") };
                let Some(every) = every_param(params) else { return err("every must be 0 (the default) or 1 to 1440 minutes") };
                let Some(limit) = limit_param(params) else { return err("limit must be 0 (no limit) or 1 to 100 items") };
                let acct = match self.rss_primary() {
                    Ok(a) => a,
                    Err(e) => return err(&e),
                };
                match self.rss_add_feed(&acct, url, every, limit) {
                    Ok(v) => ok(v),
                    Err(e) => err(&e),
                }
            }
            // params: { feed_id, every?, limit? }  changes how an existing feed is fetched (what is missing stays as it is)
            "rss_set_feed" => {
                let Some(id) = params.get("feed_id").and_then(Value::as_i64) else { return err("feed_id is required") };
                let Some(f) = self.cache.feed(id) else { return err("no such feed") };
                let Some(every) = (if params.get("every").is_some() { every_param(params) } else { Some(f.every) }) else {
                    return err("every must be 0 (the default) or 1 to 1440 minutes");
                };
                let Some(limit) = (if params.get("limit").is_some() { limit_param(params) } else { Some(f.limit) }) else {
                    return err("limit must be 0 (no limit) or 1 to 100 items");
                };
                ok(json!(self.cache.set_feed_options(id, every, limit)))
            }
            // params: { account_id, uid }  -> { data_url } of the first real picture of an item (null when it has none)
            "rss_thumb" => {
                let (Some(acct), Some(uid)) = (g("account_id"), params.get("uid").and_then(crate::rpc::as_uid)) else { return err("account_id and uid are required") };
                if !self.is_rss(acct) {
                    return err("not an RSS account");
                }
                ok(json!({ "data_url": self.rss_thumb(acct, uid as u32) }))
            }
            // params: { feed_id }
            "rss_remove" => match params.get("feed_id").and_then(Value::as_i64) {
                Some(id) => ok(json!(self.cache.remove_feed(id))),
                None => err("feed_id is required"),
            },
            // params: { account_id? }  fetches every feed now (slow and limited ones too, since it was asked for)
            "rss_refresh" => {
                let ids: Vec<String> = match g("account_id") {
                    Some(id) if self.is_rss(id) => vec![id.to_string()],
                    Some(_) => return err("not an RSS account"),
                    None => self.store.lock().unwrap().list().iter().filter(|a| a.provider == "rss").map(|a| a.id.clone()).collect(),
                };
                for id in &ids {
                    self.rss_start(id, true);
                }
                ok(json!(true))
            }
            _ => err("unknown method"),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn engine() -> Arc<Engine> {
        let d = std::env::temp_dir().join(format!("mailcore-rss-{}", crate::oauth::random_string(8)));
        Arc::new(Engine::new(d))
    }

    fn feed_xml(extra: &str) -> Vec<u8> {
        format!(
            r#"<rss version="2.0"><channel><title>News</title>
            <item><title>One</title><link>https://n.com/1</link><guid>1</guid><description>First item</description></item>
            <item><title>Two</title><link>https://n.com/2</link><guid>2</guid></item>{extra}</channel></rss>"#
        )
        .into_bytes()
    }

    #[test]
    fn rss_has_one_hidden_account_and_older_ones_are_merged() {
        let e = engine();
        // an older version left two RSS accounts, each with a feed
        let (a, b) = {
            let mut st = e.store.lock().unwrap();
            (st.add_or_replace("rss", "RSS", "-").unwrap(), st.add_or_replace("rss", "RSS 2", "-").unwrap())
        };
        assert_ne!(a, b);
        assert!(e.cache.add_feed(&a, "https://a.com/feed", "").unwrap().is_some());
        assert!(e.cache.add_feed(&b, "https://b.com/feed", "").unwrap().is_some());
        assert!(e.cache.add_feed(&b, "https://a.com/feed", "").unwrap().is_some(), "the same feed in two accounts");
        let one = e.handle("rss_add_account", &json!({}))["result"].as_str().unwrap().to_string();
        assert_eq!(one, a, "the first one stays");
        assert!(!e.is_rss(&b), "the others are gone");
        assert_eq!(e.handle("rss_add_account", &json!({ "new": true }))["result"], one.as_str(), "asking again gives the same one");
        let feeds = e.handle("rss_feeds", &json!({}))["result"].as_array().unwrap().clone();
        assert_eq!(feeds.len(), 2, "a.com once, b.com once: {feeds:?}");
        assert!(feeds.iter().all(|f| f["account_id"] == one.as_str() && f["every"] == 0 && f["limit"] == 0));
    }

    #[test]
    fn each_feed_has_its_own_interval_and_can_be_limited() {
        let e = engine();
        let acct = e.rss_primary().unwrap();
        let id = e.cache.add_feed(&acct, "https://n.com/feed", "").unwrap().unwrap();
        let f = e.cache.feed(id).unwrap();
        assert_eq!((f.every, f.limit), (0, 0));
        // no own number: the default from Settings (15 minutes unless changed)
        assert_eq!(e.feed_interval(&f), 15 * 60);
        e.handle("set_settings", &json!({ "rss_default_mins": 45 }));
        assert_eq!(e.feed_interval(&e.cache.feed(id).unwrap()), 45 * 60);
        assert_eq!(e.handle("set_settings", &json!({ "rss_default_mins": 0 }))["result"]["rss_default_mins"], 45, "out of range is ignored");
        // its own number wins
        assert_eq!(e.handle("rss_set_feed", &json!({ "feed_id": id, "every": 5 }))["result"], true);
        assert_eq!(e.feed_interval(&e.cache.feed(id).unwrap()), 5 * 60);
        assert_eq!(e.handle("rss_set_feed", &json!({ "feed_id": id, "every": 5000 }))["ok"], false);
        assert_eq!(e.handle("rss_set_feed", &json!({ "feed_id": 99999, "limit": 3 }))["ok"], false);
        assert_eq!(e.handle("rss_set_feed", &json!({ "feed_id": id, "limit": 500 }))["ok"], false);
        // 0 = back to the default; `limit` alone leaves the interval alone
        assert_eq!(e.handle("rss_set_feed", &json!({ "feed_id": id, "every": 0 }))["result"], true);
        assert_eq!(e.feed_interval(&e.cache.feed(id).unwrap()), 45 * 60);
        assert_eq!(e.handle("rss_set_feed", &json!({ "feed_id": id, "every": 10 }))["result"], true);
        assert_eq!(e.handle("rss_set_feed", &json!({ "feed_id": id, "limit": 1 }))["result"], true);
        let f = e.cache.feed(id).unwrap();
        assert_eq!((f.every, f.limit), (10, 1));
        let listed = e.handle("rss_feeds", &json!({}))["result"][0].clone();
        assert_eq!((listed["every"].as_i64(), listed["limit"].as_i64()), (Some(10), Some(1)));
        // limited: one new item per fetch (this feed's own limit is 1), the other waits for the next fetch
        e.rss_store(&f, &rss::parse(&feed_xml("")).unwrap()).unwrap();
        assert_eq!(e.handle("list_messages", &json!({ "folder": "rss" }))["result"].as_array().unwrap().len(), 1);
        let f = e.cache.feed(id).unwrap();
        e.rss_store(&f, &rss::parse(&feed_xml("")).unwrap()).unwrap();
        assert_eq!(e.handle("list_messages", &json!({ "folder": "rss" }))["result"].as_array().unwrap().len(), 2);
        // a feed that is not limited takes everything at once
        let id2 = e.cache.add_feed(&acct, "https://m.com/feed", "").unwrap().unwrap();
        let f2 = e.cache.feed(id2).unwrap();
        assert_eq!(f2.limit, 0);
        e.rss_store(&f2, &rss::parse(&feed_xml("")).unwrap()).unwrap();
        assert_eq!(e.handle("list_messages", &json!({ "folder": "rss" }))["result"].as_array().unwrap().len(), 4);
    }

    #[test]
    fn items_arrive_like_mail_and_stay_out_of_the_mail_views() {
        let e = engine();
        let acct = e.handle("rss_add_account", &json!({}))["result"].as_str().unwrap().to_string();
        assert_eq!(e.handle("rss_add_account", &json!({}))["result"], acct.as_str(), "one RSS account");
        assert!(e.is_rss(&acct));
        let id = e.cache.add_feed(&acct, "https://n.com/feed", "").unwrap().unwrap();
        assert!(e.cache.add_feed(&acct, "https://n.com/feed", "").unwrap().is_none(), "no duplicates");

        // first fetch: items appear, nothing is announced
        let f = e.cache.feed(id).unwrap();
        e.rss_store(&f, &rss::parse(&feed_xml("")).unwrap()).unwrap();
        let rows = e.handle("list_messages", &json!({ "folder": "rss" }))["result"].as_array().unwrap().clone();
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0]["from_name"], "News");
        assert_eq!(e.handle("list_messages", &json!({ "folder": "every" }))["result"].as_array().unwrap().len(), 0);
        assert_eq!(e.handle("list_messages", &json!({}))["result"].as_array().unwrap().len(), 0, "not in Everything");
        assert_eq!(e.handle("notify_poll", &json!({ "since": 0 }))["result"]["events"].as_array().unwrap().len(), 0);
        assert_eq!(e.handle("notify_poll", &json!({}))["result"]["total"], 2, "unread items count like unread mail");
        let g = e.handle("get_message", &json!({ "account_id": acct, "folder": "rss", "uid": rows[0]["uid"] }));
        assert_eq!(g["ok"], true, "{g}");
        let feeds = e.handle("rss_feeds", &json!({ "account_id": acct }))["result"].as_array().unwrap().clone();
        assert_eq!((feeds[0]["title"].as_str(), feeds[0]["unread"].as_u64()), (Some("News"), Some(2)));

        // a later fetch: only the new item is added, and announced
        let f = e.cache.feed(id).unwrap();
        let more = r#"<item><title>Three</title><link>https://n.com/3</link><guid>3</guid></item>"#;
        e.rss_store(&f, &rss::parse(&feed_xml(more)).unwrap()).unwrap();
        e.rss_store(&f, &rss::parse(&feed_xml(more)).unwrap()).unwrap(); // again: nothing new
        assert_eq!(e.handle("list_messages", &json!({ "folder": "rss" }))["result"].as_array().unwrap().len(), 3);
        let ev = e.handle("notify_poll", &json!({ "since": 0 }))["result"]["events"].as_array().unwrap().clone();
        assert_eq!(ev.len(), 1);
        assert_eq!((ev[0]["account"].as_str(), ev[0]["from"].as_str(), ev[0]["subject"].as_str()), (Some("RSS"), Some("News"), Some("Three")));

        // read / unread work without any server, and survive the next fetch
        let uid = rows[0]["uid"].as_u64().unwrap();
        e.handle("set_read", &json!({ "refs": [{ "account_id": acct, "folder": "rss", "uid": uid }], "read": true }));
        assert_eq!(e.cache.pending_ops(&acct).len(), 0, "nothing queued for a mail server");
        assert_eq!(e.handle("notify_poll", &json!({}))["result"]["total"], 2);
        let f = e.cache.feed(id).unwrap();
        e.rss_store(&f, &rss::parse(&feed_xml(more)).unwrap()).unwrap();
        assert_eq!(e.handle("notify_poll", &json!({}))["result"]["total"], 2);

        // deleted items do not come back
        e.handle("move_messages", &json!({ "refs": [{ "account_id": acct, "folder": "rss", "uid": uid }], "to": "trash" }));
        e.rss_store(&f, &rss::parse(&feed_xml(more)).unwrap()).unwrap();
        assert_eq!(e.handle("list_messages", &json!({ "folder": "rss" }))["result"].as_array().unwrap().len(), 2);

        // removing the feed removes its items
        assert_eq!(e.handle("rss_remove", &json!({ "feed_id": id }))["result"], true);
        assert_eq!(e.handle("list_messages", &json!({ "folder": "rss" }))["result"].as_array().unwrap().len(), 0);
        assert_eq!(e.handle("rss_feeds", &json!({}))["result"].as_array().unwrap().len(), 0);
    }

    #[test]
    fn many_new_items_make_one_notification() {
        let e = engine();
        let acct = e.handle("rss_add_account", &json!({}))["result"].as_str().unwrap().to_string();
        let id = e.cache.add_feed(&acct, "https://n.com/feed", "").unwrap().unwrap();
        let f = e.cache.feed(id).unwrap();
        e.rss_store(&f, &rss::parse(&feed_xml("")).unwrap()).unwrap();
        let f = e.cache.feed(id).unwrap();
        let extra: String = (10..20).map(|i| format!("<item><title>T{i}</title><guid>g{i}</guid></item>")).collect();
        e.rss_store(&f, &rss::parse(&feed_xml(&extra)).unwrap()).unwrap();
        let ev = e.handle("notify_poll", &json!({ "since": 0 }))["result"]["events"].as_array().unwrap().clone();
        assert_eq!(ev.len(), 1);
        assert_eq!(ev[0]["subject"], "10 new items");
    }

    #[test]
    fn refreshing_an_rss_account_never_talks_to_a_mail_server() {
        let e = engine();
        let acct = e.handle("rss_add_account", &json!({}))["result"].as_str().unwrap().to_string();
        assert_eq!(e.handle("sync_now", &json!({ "account_id": acct }))["ok"], true);
        e.start_sync(None);
        for _ in 0..50 {
            if !e.status.lock().unwrap().get(&acct).map(|s| s.syncing).unwrap_or(false) {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(40));
        }
        let st = e.handle("sync_status", &json!({}))["result"][&acct].clone();
        assert!(st["error"].is_null(), "{st}");
        assert_eq!(e.handle("rss_add", &json!({ "url": "ftp://x.com" }))["ok"], false);
        assert_eq!(e.handle("rss_add", &json!({ "url": "x.com", "every": 5000 }))["ok"], false);
        assert_eq!(e.handle("rss_add", &json!({ "url": "x.com", "limit": 101 }))["ok"], false);
        assert_eq!(e.handle("rss_refresh", &json!({ "account_id": "nope" }))["ok"], false);
    }
}
