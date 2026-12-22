//! Public holidays of a country, for the calendar's "Holidays" dots. The list is downloaded by the
//! engine (the page may not reach the network), kept on disk per country and refreshed once a
//! month; when the network is not there the copy on disk is used.
//!
//! Sources: Google's public holiday calendar of the country (an .ics file, no key needed), and
//! as a second try the Nager.Date list. Nothing about the person is sent but the country code.

use std::io::Read;
use std::path::Path;
use std::time::Duration;

use serde_json::{json, Value};

use crate::caldate as cd;

const MAX_BYTES: u64 = 4 * 1024 * 1024;
/// A copy on disk younger than this is used without asking the network.
pub const FRESH_SECS: i64 = 30 * 86400;

/// Two letters, A-Z: the only thing that is put into an address.
pub fn clean_country(s: &str) -> Option<String> {
    let c = s.trim().to_ascii_uppercase();
    (c.len() == 2 && c.chars().all(|x| x.is_ascii_uppercase())).then_some(c)
}

fn get_text(url: &str) -> Result<String, String> {
    let resp = crate::http::agent()?
        .get(url)
        .timeout(Duration::from_secs(15))
        .call()
        .map_err(|e| match e {
            ureq::Error::Status(c, _) => format!("HTTP {c}"),
            e => e.to_string().chars().take(80).collect(),
        })?;
    let mut buf = String::new();
    resp.into_reader().take(MAX_BYTES).read_to_string(&mut buf).map_err(|e| e.to_string())?;
    Ok(buf)
}

fn unescape(s: &str) -> String {
    s.replace("\\n", " ").replace("\\N", " ").replace("\\,", ",").replace("\\;", ";").replace("\\\\", "\\").trim().to_string()
}

/// "20261217" or "20261217T000000Z" -> "2026-12-17"
fn ics_date(v: &str) -> Option<String> {
    let d: String = v.chars().take(8).collect();
    if d.len() != 8 || !d.chars().all(|c| c.is_ascii_digit()) {
        return None;
    }
    Some(format!("{}-{}-{}", &d[0..4], &d[4..6], &d[6..8]))
}

/// (date "YYYY-MM-DD", name) pairs of an .ics file; an event over several days gives one pair per
/// day (at most 7).
pub fn parse_ics(body: &str) -> Vec<(String, String)> {
    // unfold: a line that starts with a space or tab continues the one before
    let mut lines: Vec<String> = vec![];
    for raw in body.lines() {
        let line = raw.trim_end_matches('\r');
        if (line.starts_with(' ') || line.starts_with('\t')) && !lines.is_empty() {
            lines.last_mut().unwrap().push_str(&line[1..]);
        } else {
            lines.push(line.to_string());
        }
    }
    let mut out = vec![];
    let (mut inside, mut start, mut end, mut name) = (false, None::<String>, None::<String>, String::new());
    for l in lines {
        if l == "BEGIN:VEVENT" {
            inside = true;
            start = None;
            end = None;
            name.clear();
        } else if l == "END:VEVENT" {
            if let (Some(s), true) = (start.take(), !name.is_empty()) {
                let first = cd::parse_date(&s);
                let last = end.take().and_then(|e| cd::parse_date(&e)).map(|e| e - 1); // DTEND is the day after
                if let Some(f) = first {
                    let l = last.filter(|l| *l > f).unwrap_or(f).min(f + 6);
                    for d in f..=l {
                        out.push((cd::fmt_date(d), name.clone()));
                    }
                }
            }
            inside = false;
        } else if inside {
            let Some((k, v)) = l.split_once(':') else { continue };
            let key = k.split(';').next().unwrap_or("");
            match key {
                "DTSTART" => start = ics_date(v),
                "DTEND" => end = ics_date(v),
                "SUMMARY" => name = unescape(v),
                _ => {}
            }
        }
    }
    out
}

/// Nager.Date: [{ "date": "2026-03-20", "localName": "...", "name": "Independence Day" }, ...]
pub fn parse_nager(body: &str) -> Vec<(String, String)> {
    let Ok(Value::Array(a)) = serde_json::from_str::<Value>(body) else { return vec![] };
    a.iter()
        .filter_map(|h| {
            let d = h["date"].as_str()?;
            let n = h["name"].as_str().or_else(|| h["localName"].as_str())?;
            cd::parse_date(d)?;
            Some((d.to_string(), n.to_string()))
        })
        .collect()
}

fn sorted(mut v: Vec<(String, String)>) -> Vec<(String, String)> {
    v.sort();
    v.dedup();
    v
}

/// Downloads the holidays of `country` (two capital letters).
pub fn download(country: &str, this_year: i64) -> Result<Vec<(String, String)>, String> {
    let cc = clean_country(country).ok_or("bad country code")?;
    let google = format!("https://calendar.google.com/calendar/ical/en.{}%23holiday%40group.v.calendar.google.com/public/basic.ics", cc.to_ascii_lowercase());
    let first_err = match get_text(&google) {
        Ok(body) => {
            let v = sorted(parse_ics(&body));
            if !v.is_empty() {
                return Ok(v);
            }
            "no holidays listed".to_string()
        }
        Err(e) => e,
    };
    let mut v = vec![];
    for y in [this_year, this_year + 1] {
        if let Ok(body) = get_text(&format!("https://date.nager.at/api/v3/PublicHolidays/{y}/{cc}")) {
            v.extend(parse_nager(&body));
        }
    }
    let v = sorted(v);
    if v.is_empty() {
        Err(format!("Could not get the holidays of {cc} ({first_err})"))
    } else {
        Ok(v)
    }
}

/// The copy on disk: (fetched at unix seconds, items).
pub fn load(dir: &Path, country: &str) -> Option<(i64, Vec<(String, String)>)> {
    let cc = clean_country(country)?;
    let v: Value = serde_json::from_str(&std::fs::read_to_string(dir.join(format!("holidays-{cc}.json"))).ok()?).ok()?;
    let items = v["items"]
        .as_array()?
        .iter()
        .filter_map(|x| Some((x[0].as_str()?.to_string(), x[1].as_str()?.to_string())))
        .collect();
    Some((v["fetched"].as_i64()?, items))
}

pub fn save(dir: &Path, country: &str, fetched: i64, items: &[(String, String)]) {
    if let Some(cc) = clean_country(country) {
        let _ = std::fs::write(dir.join(format!("holidays-{cc}.json")), json!({ "fetched": fetched, "items": items }).to_string());
    }
}

/// The holidays to show: the copy on disk when it is fresh, otherwise a new download (the old copy
/// stays if that fails). -> { country, items: [{ date, name }] }
pub fn get(dir: &Path, country: &str, now: i64) -> Result<Value, String> {
    let cc = clean_country(country).ok_or("Use a two-letter country code, for example TN.")?;
    let disk = load(dir, &cc);
    let items = match disk {
        Some((t, items)) if now - t < FRESH_SECS => items,
        old => match download(&cc, cd::civil_from_days(now.div_euclid(86400)).0) {
            Ok(items) => {
                save(dir, &cc, now, &items);
                items
            }
            Err(e) => match old {
                Some((_, items)) => items,
                None => return Err(e),
            },
        },
    };
    Ok(json!({ "country": cc, "items": items.iter().map(|(d, n)| json!({ "date": d, "name": n })).collect::<Vec<_>>() }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn country_codes_are_two_letters() {
        assert_eq!(clean_country(" tn ").as_deref(), Some("TN"));
        assert!(clean_country("TUN").is_none() && clean_country("t1").is_none() && clean_country("").is_none());
        assert!(clean_country("t/").is_none());
    }

    #[test]
    fn reads_an_ics_file() {
        let ics = "BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nDTSTART;VALUE=DATE:20261217\r\nDTEND;VALUE=DATE:20261218\r\nSUMMARY:Revolution and Youth\r\n  Day\r\nEND:VEVENT\r\n\
BEGIN:VEVENT\r\nDTSTART;VALUE=DATE:20260320\r\nDTEND;VALUE=DATE:20260322\r\nSUMMARY:Eid al-Fitr\\, two days\r\nEND:VEVENT\r\nBEGIN:VEVENT\r\nDTSTART:bad\r\nSUMMARY:x\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n";
        let v = sorted(parse_ics(ics));
        assert_eq!(v, vec![
            ("2026-03-20".to_string(), "Eid al-Fitr, two days".to_string()),
            ("2026-03-21".to_string(), "Eid al-Fitr, two days".to_string()),
            ("2026-12-17".to_string(), "Revolution and Youth Day".to_string()),
        ]);
    }

    #[test]
    fn reads_nager_json() {
        let v = parse_nager(r#"[{"date":"2026-01-01","localName":"Nouvel an","name":"New Year's Day"},{"date":"bad","name":"x"}]"#);
        assert_eq!(v, vec![("2026-01-01".to_string(), "New Year's Day".to_string())]);
        assert!(parse_nager("nope").is_empty());
    }

    #[test]
    fn a_fresh_copy_on_disk_is_used_without_the_network() {
        let dir = std::env::temp_dir().join(format!("mailcore-hol-{}", crate::oauth::random_string(8)));
        std::fs::create_dir_all(&dir).unwrap();
        save(&dir, "tn", 1_000_000, &[("2026-03-20".to_string(), "Independence Day".to_string())]);
        let r = get(&dir, "tn", 1_000_000 + 3600).unwrap();
        assert_eq!(r["country"], "TN");
        assert_eq!(r["items"][0]["name"], "Independence Day");
        assert!(get(&dir, "t", 0).is_err());
    }
}
