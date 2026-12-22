//! Calendar dates without a library. A "day" is the number of days since 1970-01-01.
//! No dependencies, so it can be tested alone.

pub fn is_leap(y: i64) -> bool {
    (y % 4 == 0 && y % 100 != 0) || y % 400 == 0
}

pub fn days_in_month(y: i64, m: u32) -> u32 {
    match m {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 => {
            if is_leap(y) {
                29
            } else {
                28
            }
        }
        _ => 0,
    }
}

pub fn days_from_civil(y: i64, m: u32, d: u32) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = (if y >= 0 { y } else { y - 399 }) / 400;
    let yoe = y - era * 400;
    let mp = (m as i64 + 9) % 12;
    let doy = (153 * mp + 2) / 5 + d as i64 - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146097 + doe - 719468
}

pub fn civil_from_days(z: i64) -> (i64, u32, u32) {
    let z = z + 719468;
    let era = (if z >= 0 { z } else { z - 146096 }) / 146097;
    let doe = z - era * 146097;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = (if mp < 10 { mp + 3 } else { mp - 9 }) as u32;
    (if m <= 2 { y + 1 } else { y }, m, d)
}

/// "2026-11-12" -> day number. Only real dates are accepted.
pub fn parse_date(s: &str) -> Option<i64> {
    let b = s.as_bytes();
    if b.len() != 10 || b[4] != b'-' || b[7] != b'-' {
        return None;
    }
    let y: i64 = s.get(0..4)?.parse().ok()?;
    let m: u32 = s.get(5..7)?.parse().ok()?;
    let d: u32 = s.get(8..10)?.parse().ok()?;
    if !(1..=12).contains(&m) || d < 1 || d > days_in_month(y, m) {
        return None;
    }
    Some(days_from_civil(y, m, d))
}

pub fn fmt_date(day: i64) -> String {
    let (y, m, d) = civil_from_days(day);
    format!("{y:04}-{m:02}-{d:02}")
}

/// "14:30" -> minutes since midnight.
pub fn parse_hm(s: &str) -> Option<i64> {
    let b = s.as_bytes();
    if b.len() != 5 || b[2] != b':' {
        return None;
    }
    let h: i64 = s.get(0..2)?.parse().ok()?;
    let m: i64 = s.get(3..5)?.parse().ok()?;
    if h > 23 || m > 59 {
        return None;
    }
    Some(h * 60 + m)
}

pub fn fmt_hm(minutes: i64) -> String {
    let m = minutes.rem_euclid(1440);
    format!("{:02}:{:02}", m / 60, m % 60)
}

/// 0 = Monday ... 6 = Sunday.
pub fn weekday(day: i64) -> i64 {
    (day + 3).rem_euclid(7)
}

/// RFC 3339 / ISO 8601 date-time -> unix seconds. A date-time without an offset counts as UTC
/// (Microsoft Graph sends those when asked for UTC). Fractions of a second are ignored.
pub fn parse_rfc3339(s: &str) -> Option<i64> {
    let s = s.trim();
    let day = parse_date(s.get(0..10)?)?;
    let b = s.as_bytes();
    if b.len() < 16 || (b[10] != b'T' && b[10] != b' ') {
        return None;
    }
    let hm = parse_hm(s.get(11..16)?)?;
    let mut rest = &s[16..];
    let mut sec = 0i64;
    if rest.starts_with(':') {
        sec = rest.get(1..3)?.parse().ok()?;
        if sec > 60 {
            return None;
        }
        rest = &rest[3..];
        if rest.starts_with('.') {
            let n = rest[1..].bytes().take_while(|c| c.is_ascii_digit()).count();
            rest = &rest[1 + n..];
        }
    }
    let off = if rest.is_empty() || rest == "Z" || rest == "z" {
        0
    } else {
        let sign = match rest.as_bytes()[0] {
            b'+' => 1,
            b'-' => -1,
            _ => return None,
        };
        let o = &rest[1..];
        let (h, m) = match o.len() {
            5 if o.as_bytes()[2] == b':' => (o.get(0..2)?, o.get(3..5)?),
            4 => (o.get(0..2)?, o.get(2..4)?),
            2 => (o, "00"),
            _ => return None,
        };
        sign * (h.parse::<i64>().ok()? * 60 + m.parse::<i64>().ok()?)
    };
    Some(day * 86400 + hm * 60 + sec - off * 60)
}

/// unix seconds -> "2026-11-12T09:30:00Z"
pub fn fmt_rfc3339(ts: i64) -> String {
    let day = ts.div_euclid(86400);
    let sod = ts.rem_euclid(86400);
    format!("{}T{:02}:{:02}:{:02}Z", fmt_date(day), sod / 3600, sod % 3600 / 60, sod % 60)
}

/// A wall-clock time on a day, in a zone `tz_east` minutes east of UTC -> unix seconds.
pub fn local_to_utc(day: i64, minutes: i64, tz_east: i64) -> i64 {
    day * 86400 + minutes * 60 - tz_east * 60
}

/// The day (and minutes into it) of a moment, in a zone `tz_east` minutes east of UTC.
pub fn utc_to_local(ts: i64, tz_east: i64) -> (i64, i64) {
    let l = ts + tz_east * 60;
    (l.div_euclid(86400), l.rem_euclid(86400) / 60)
}

/// Does an event that starts on day `start` and repeats ("none", "daily", "weekly",
/// "monthly", "yearly") happen on `day`? `until` is the last day it may happen.
pub fn occurs(repeat: &str, start: i64, until: Option<i64>, day: i64) -> bool {
    if day < start || until.map_or(false, |u| day > u) {
        return false;
    }
    let (_, sm, sd) = civil_from_days(start);
    let (_, m, d) = civil_from_days(day);
    match repeat {
        "daily" => true,
        "weekly" => (day - start) % 7 == 0,
        "monthly" => d == sd,
        "yearly" => d == sd && m == sm,
        _ => day == start,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn civil_round_trip_and_known_days() {
        assert_eq!(days_from_civil(1970, 1, 1), 0);
        assert_eq!(days_from_civil(2000, 3, 1), 11017);
        assert_eq!(civil_from_days(0), (1970, 1, 1));
        assert_eq!(civil_from_days(-1), (1969, 12, 31));
        for d in (-800_000..800_000).step_by(997) {
            let (y, m, dd) = civil_from_days(d);
            assert_eq!(days_from_civil(y, m, dd), d);
        }
    }

    #[test]
    fn parses_and_rejects_dates() {
        assert_eq!(parse_date("2026-11-12").map(fmt_date).as_deref(), Some("2026-11-12"));
        assert!(parse_date("2026-02-29").is_none());
        assert!(parse_date("2028-02-29").is_some());
        assert!(parse_date("2026-13-01").is_none());
        assert!(parse_date("26-11-12").is_none());
        assert!(parse_date("2026/11/12").is_none());
        assert_eq!(parse_hm("09:05"), Some(545));
        assert!(parse_hm("24:00").is_none() && parse_hm("9:05").is_none());
        assert_eq!(fmt_hm(545), "09:05");
    }

    #[test]
    fn weekdays() {
        // 2026-11-11 is a Wednesday (2), 1970-01-01 a Thursday (3)
        assert_eq!(weekday(parse_date("2026-11-11").unwrap()), 2);
        assert_eq!(weekday(0), 3);
        assert_eq!(weekday(-1), 2);
    }

    #[test]
    fn rfc3339_forms() {
        let utc = parse_rfc3339("2026-11-12T14:00:00Z").unwrap();
        assert_eq!(parse_rfc3339("2026-11-12T15:00:00+01:00"), Some(utc));
        assert_eq!(parse_rfc3339("2026-11-12T09:00:00-05:00"), Some(utc));
        assert_eq!(parse_rfc3339("2026-11-12T14:00:00.0000000"), Some(utc)); // Graph, no offset
        assert_eq!(parse_rfc3339("2026-11-12T14:00:00.123Z"), Some(utc));
        assert_eq!(parse_rfc3339("2026-11-12T14:00Z"), Some(utc));
        assert_eq!(parse_rfc3339("2026-11-12T15:00:00+0100"), Some(utc));
        assert!(parse_rfc3339("2026-11-12").is_none());
        assert!(parse_rfc3339("garbage").is_none());
        assert!(parse_rfc3339("2026-11-12T14:00:00*").is_none());
        assert_eq!(fmt_rfc3339(utc), "2026-11-12T14:00:00Z");
        assert_eq!(parse_rfc3339(&fmt_rfc3339(0)), Some(0));
    }

    #[test]
    fn local_and_utc() {
        let d = parse_date("2026-11-12").unwrap();
        // Tunis is UTC+1: 14:00 there is 13:00 UTC
        assert_eq!(local_to_utc(d, 14 * 60, 60), d * 86400 + 13 * 3600);
        assert_eq!(utc_to_local(local_to_utc(d, 14 * 60, 60), 60), (d, 14 * 60));
        // west of UTC the local day can start on the previous UTC day
        assert_eq!(utc_to_local(d * 86400 + 3600, -300), (d - 1, 20 * 60));
    }

    #[test]
    fn repeats() {
        let s = parse_date("2026-01-31").unwrap();
        let day = |t: &str| parse_date(t).unwrap();
        assert!(occurs("none", s, None, s) && !occurs("none", s, None, s + 1));
        assert!(occurs("daily", s, None, s + 40) && !occurs("daily", s, None, s - 1));
        assert!(occurs("weekly", s, None, s + 14) && !occurs("weekly", s, None, s + 10));
        // a monthly event on the 31st simply skips shorter months
        assert!(occurs("monthly", s, None, day("2026-03-31")) && !occurs("monthly", s, None, day("2026-02-28")));
        assert!(occurs("yearly", s, None, day("2027-01-31")) && !occurs("yearly", s, None, day("2027-02-28")));
        assert!(occurs("weekly", s, Some(s + 14), s + 14) && !occurs("weekly", s, Some(s + 14), s + 21));
    }
}
