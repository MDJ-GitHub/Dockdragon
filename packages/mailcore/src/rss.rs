//! RSS 2.0, RSS 1.0 (RDF) and Atom feeds: downloading, parsing, and finding the feed address on a web page.
use std::{collections::HashMap, io::Read};

use crate::{caldate as cd, html_mail};

const MAX_BYTES: u64 = 6 * 1024 * 1024;
const MAX_ITEMS: usize = 100;
const MAX_TEXT: usize = 20_000;
const MAX_HTML: usize = 200_000;

#[derive(Debug, Clone, PartialEq)]
pub struct Item {
    pub guid: String,
    pub title: String,
    pub link: String,
    pub ts: Option<i64>,
    pub text: String,
    pub html: Option<String>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Parsed {
    pub title: String,
    pub items: Vec<Item>,
}

/// "example.com/feed" -> "https://example.com/feed"; only http(s) addresses are accepted.
pub fn normalize_url(input: &str) -> Result<String, String> {
    let s = input.trim();
    if s.is_empty() {
        return Err("Type the address of a feed or website.".into());
    }
    let s = if let Some(rest) = s.strip_prefix("feed://") { format!("https://{rest}") } else { s.to_string() };
    let with_scheme = if s.contains("://") { s } else { format!("https://{s}") };
    let u = url::Url::parse(&with_scheme).map_err(|_| "That is not a valid web address.".to_string())?;
    if !matches!(u.scheme(), "http" | "https") || u.host_str().is_none() {
        return Err("Only http and https addresses work.".into());
    }
    Ok(u.to_string())
}

/// Downloads a page (at most 6 MB).
pub fn fetch(url: &str) -> Result<Vec<u8>, String> {
    let agent = crate::http::agent()?;
    let r = agent
        .get(url)
        .set("User-Agent", "Mozilla/5.0 (compatible; Dockium Hub feed reader)")
        .set("Accept", "application/rss+xml, application/atom+xml, application/xml;q=0.9, text/xml;q=0.8, text/html;q=0.6, */*;q=0.5")
        .call()
        .map_err(|e| match e {
            ureq::Error::Status(c, _) => format!("the server answered HTTP {c}"),
            other => other.to_string().chars().take(120).collect(),
        })?;
    let mut buf = Vec::new();
    r.into_reader().take(MAX_BYTES + 1).read_to_end(&mut buf).map_err(|e| e.to_string())?;
    if buf.len() as u64 > MAX_BYTES {
        return Err("the feed is too large".into());
    }
    Ok(buf)
}

/// Stable id of an item inside a feed (the engine's message number).
pub fn uid_for(feed_url: &str, guid: &str) -> u32 {
    let mut h: u32 = 0x811c_9dc5;
    for b in feed_url.bytes().chain(std::iter::once(0)).chain(guid.bytes()) {
        h ^= b as u32;
        h = h.wrapping_mul(0x0100_0193);
    }
    h.max(1)
}

fn decode_entities(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut rest = s;
    while let Some(i) = rest.find('&') {
        out.push_str(&rest[..i]);
        let tail = &rest[i..];
        let Some(j) = tail.find(';').filter(|j| *j <= 10) else {
            out.push('&');
            rest = &tail[1..];
            continue;
        };
        let name = &tail[1..j];
        let ch = match name {
            "amp" => Some('&'),
            "lt" => Some('<'),
            "gt" => Some('>'),
            "quot" => Some('"'),
            "apos" => Some('\''),
            "nbsp" => Some(' '),
            "hellip" => Some('\u{2026}'),
            "ndash" => Some('\u{2013}'),
            "mdash" => Some('\u{2014}'),
            "rsquo" | "lsquo" => Some('\''),
            "ldquo" | "rdquo" => Some('"'),
            n if n.starts_with("#x") || n.starts_with("#X") => u32::from_str_radix(&n[2..], 16).ok().and_then(char::from_u32),
            n if n.starts_with('#') => n[1..].parse::<u32>().ok().and_then(char::from_u32),
            _ => None,
        };
        match ch {
            Some(c) => {
                out.push(c);
                rest = &tail[j + 1..];
            }
            None => {
                out.push('&');
                rest = &tail[1..];
            }
        }
    }
    out.push_str(rest);
    out
}

/// Text of a piece of HTML: tags dropped, paragraphs kept as line breaks, entities decoded.
pub(crate) fn strip_tags(html: &str) -> String {
    let mut out = String::with_capacity(html.len());
    let mut in_tag = false;
    let mut tag = String::new();
    let mut skip_until: Option<&str> = None;
    let lower_all = html.to_ascii_lowercase();
    let mut i = 0;
    let bytes = html.as_bytes();
    while i < bytes.len() {
        let c = html[i..].chars().next().unwrap();
        if let Some(end) = skip_until {
            if lower_all[i..].starts_with(end) {
                skip_until = None;
                i += end.len();
                continue;
            }
            i += c.len_utf8();
            continue;
        }
        if in_tag {
            if c == '>' {
                in_tag = false;
                let name = tag.trim_start_matches('/').split(|ch: char| ch.is_whitespace() || ch == '/').next().unwrap_or("").to_ascii_lowercase();
                match name.as_str() {
                    "p" | "div" | "br" | "li" | "tr" | "h1" | "h2" | "h3" | "h4" | "h5" | "h6" | "blockquote" => out.push('\n'),
                    _ => {}
                }
                tag.clear();
            } else {
                tag.push(c);
            }
            i += c.len_utf8();
            continue;
        }
        if c == '<' {
            if lower_all[i..].starts_with("<script") {
                skip_until = Some("</script>");
            } else if lower_all[i..].starts_with("<style") {
                skip_until = Some("</style>");
            } else {
                in_tag = true;
            }
            i += 1;
            continue;
        }
        out.push(c);
        i += c.len_utf8();
    }
    let text = decode_entities(&out);
    let mut lines: Vec<String> = vec![];
    let mut blank = false;
    for l in text.lines() {
        let t = l.split_whitespace().collect::<Vec<_>>().join(" ");
        if t.is_empty() {
            if !blank && !lines.is_empty() {
                lines.push(String::new());
            }
            blank = true;
        } else {
            lines.push(t);
            blank = false;
        }
    }
    while lines.last().is_some_and(|l| l.is_empty()) {
        lines.pop();
    }
    lines.join("\n")
}

fn cut(s: &str, max: usize) -> String {
    if s.chars().count() <= max {
        return s.to_string();
    }
    let mut t: String = s.chars().take(max).collect();
    t.push('\u{2026}');
    t
}

/// RFC 3339 / ISO 8601 and RFC 2822 dates (what feeds use).
pub fn parse_date(s: &str) -> Option<i64> {
    let s = s.trim();
    if let Some(t) = cd::parse_rfc3339(s) {
        return Some(t);
    }
    if s.len() == 10 {
        if let Some(d) = cd::parse_date(s) {
            return Some(d * 86400);
        }
    }
    let s = s.split_once(',').map(|x| x.1).unwrap_or(s).trim();
    let p: Vec<&str> = s.split_whitespace().collect();
    if p.len() < 4 {
        return None;
    }
    let day: u32 = p[0].parse().ok()?;
    let months = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
    let lm = p[1].to_ascii_lowercase();
    let mon = months.iter().position(|m| lm.starts_with(m))? as u32 + 1;
    let mut year: i64 = p[2].parse().ok()?;
    if year < 100 {
        year += if year < 70 { 2000 } else { 1900 };
    }
    let mut t = p[3].split(':');
    let (h, mi, sec): (i64, i64, i64) = (t.next()?.parse().ok()?, t.next().unwrap_or("0").parse().ok()?, t.next().unwrap_or("0").parse().ok()?);
    let tz = match p.get(4).copied().unwrap_or("GMT") {
        "GMT" | "UT" | "UTC" | "Z" => 0,
        "EST" => -300,
        "EDT" => -240,
        "CST" => -360,
        "CDT" => -300,
        "MST" => -420,
        "MDT" => -360,
        "PST" => -480,
        "PDT" => -420,
        z if (z.starts_with('+') || z.starts_with('-')) && z.len() == 5 => {
            let sign = if z.starts_with('-') { -1 } else { 1 };
            let hh: i64 = z[1..3].parse().ok()?;
            let mm: i64 = z[3..5].parse().ok()?;
            sign * (hh * 60 + mm)
        }
        _ => 0,
    };
    if !(1..=12).contains(&mon) || day == 0 || day > 31 || h > 23 || mi > 59 || sec > 60 {
        return None;
    }
    Some(cd::days_from_civil(year, mon, day) * 86400 + h * 3600 + mi * 60 + sec - tz * 60)
}

type Node<'a, 'b> = roxmltree::Node<'a, 'b>;

fn child<'a, 'b>(n: Node<'a, 'b>, name: &str) -> Option<Node<'a, 'b>> {
    n.children().find(|c| c.is_element() && c.tag_name().name() == name)
}

/// The text of an element; markup inside it (Atom xhtml) is kept as markup.
fn inner(n: Node, input: &str) -> String {
    if n.children().any(|c| c.is_element()) {
        n.children().map(|c| &input[c.range()]).collect::<String>()
    } else {
        n.text().unwrap_or("").to_string()
    }
}

fn first_text(n: Node, input: &str, names: &[&str]) -> Option<String> {
    names.iter().find_map(|nm| child(n, nm).map(|c| inner(c, input)).filter(|t| !t.trim().is_empty()))
}

fn item_link(n: Node) -> String {
    let mut best: Option<(u8, String)> = None;
    for c in n.children().filter(|c| c.is_element() && c.tag_name().name() == "link") {
        let (href, rel) = (c.attribute("href"), c.attribute("rel").unwrap_or("alternate"));
        let cand = match href {
            Some(h) if !h.trim().is_empty() => Some((if rel == "alternate" { 0 } else { 1 }, h.trim().to_string())),
            _ => c.text().map(|t| t.trim().to_string()).filter(|t| !t.is_empty()).map(|t| (0, t)),
        };
        if let Some(c) = cand {
            if best.as_ref().map_or(true, |b| c.0 < b.0) {
                best = Some(c);
            }
        }
    }
    best.map(|b| b.1).unwrap_or_default()
}

/// A picture an item points at outside its text: <media:thumbnail>, <media:content>, <enclosure type="image/..">,
/// <itunes:image>. Only plain http(s) addresses are used.
fn item_image(n: Node) -> Option<String> {
    let good = |u: &str| -> Option<String> {
        let u = u.trim();
        let bad = u.chars().any(|c| matches!(c, '"' | '\'' | '<' | '>' | ' ' | '\n' | '\t'));
        ((u.starts_with("https://") || u.starts_with("http://")) && !bad).then(|| u.to_string())
    };
    let is_img = |e: Node| -> bool {
        let ty = e.attribute("type").unwrap_or("").to_ascii_lowercase();
        let medium = e.attribute("medium").unwrap_or("").to_ascii_lowercase();
        let url = e.attribute("url").or_else(|| e.attribute("href")).unwrap_or("").to_ascii_lowercase();
        let path = url.split(|c| c == '?' || c == '#').next().unwrap_or("").to_string();
        ty.starts_with("image/") || medium == "image" || [".jpg", ".jpeg", ".png", ".gif", ".webp", ".avif"].iter().any(|x| path.ends_with(x))
    };
    for e in n.descendants().filter(|e| e.is_element() && *e != n) {
        let url = match e.tag_name().name() {
            "thumbnail" => e.attribute("url"),
            "content" | "enclosure" if is_img(e) => e.attribute("url"),
            "image" => e.attribute("href").or_else(|| e.attribute("url")),
            "link" if e.attribute("rel") == Some("enclosure") && is_img(e) => e.attribute("href"),
            _ => None,
        };
        if let Some(u) = url.and_then(good) {
            return Some(u);
        }
    }
    None
}

fn text_to_html(t: &str) -> String {
    t.split("\n\n")
        .filter(|p| !p.trim().is_empty())
        .map(|p| format!("<p>{}</p>", p.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('\n', "<br>")))
        .collect()
}

fn looks_like_html(s: &str) -> bool {
    let l = s.to_ascii_lowercase();
    ["<p", "<br", "<div", "<a ", "<img", "<ul", "<li", "<b>", "<i>", "<strong", "<em", "<span", "<h1", "<h2", "<h3", "<blockquote", "<pre", "<table"].iter().any(|t| l.contains(t))
}

pub fn parse(bytes: &[u8]) -> Result<Parsed, String> {
    let owned = String::from_utf8_lossy(bytes);
    let input = owned.trim_start_matches('\u{feff}').trim_start();
    let opt = roxmltree::ParsingOptions { allow_dtd: true, ..Default::default() };
    let not_feed = || "this address is not an RSS or Atom feed".to_string();
    let doc = roxmltree::Document::parse_with_options(input, opt).map_err(|_| not_feed())?;
    let root = doc.root_element();
    if !matches!(root.tag_name().name(), "rss" | "RDF" | "feed") {
        return Err(not_feed());
    }
    let holder = if root.tag_name().name() == "feed" { Some(root) } else { child(root, "channel") };
    let title = holder
        .and_then(|h| child(h, "title"))
        .map(|t| strip_tags(&inner(t, input)))
        .unwrap_or_default()
        .lines()
        .next()
        .unwrap_or("")
        .trim()
        .to_string();
    let mut items = vec![];
    for n in root.descendants().filter(|n| n.is_element() && matches!(n.tag_name().name(), "item" | "entry")) {
        if items.len() >= MAX_ITEMS {
            break;
        }
        let title = first_text(n, input, &["title"]).map(|t| strip_tags(&t)).unwrap_or_default().replace('\n', " ").trim().to_string();
        let link = item_link(n);
        let id = first_text(n, input, &["guid", "id"]).map(|g| g.trim().to_string()).unwrap_or_default();
        let guid = [id, link.clone(), title.clone()].into_iter().find(|s| !s.is_empty()).unwrap_or_default();
        if guid.is_empty() {
            continue;
        }
        let ts = first_text(n, input, &["pubDate", "published", "updated", "date", "issued", "modified"]).and_then(|d| parse_date(&d));
        let body = first_text(n, input, &["encoded", "content", "description", "summary"]).unwrap_or_default();
        let (text, mut html) = if looks_like_html(&body) {
            let h = html_mail::sanitize(&body, &HashMap::new());
            (strip_tags(&body), Some(cut_html(h)))
        } else {
            (decode_entities(body.trim()), None)
        };
        // A picture that is only attached to the item (not inside its text) goes in front of the text.
        if let Some(img) = item_image(n) {
            let inside = body.contains("<img") || html.as_deref().is_some_and(|h| h.contains("<img"));
            if !inside {
                let tag = format!("<p><img src=\"{}\"></p>", img.replace('&', "&amp;"));
                html = Some(match html {
                    Some(h) => format!("{tag}{h}"),
                    None => format!("{tag}{}", text_to_html(&text)),
                });
            }
        }
        items.push(Item { guid, title: if title.is_empty() { cut(&text.replace('\n', " "), 80) } else { title }, link, ts, text: cut(&text, MAX_TEXT), html });
    }
    Ok(Parsed { title, items })
}

fn cut_html(h: String) -> String {
    if h.len() <= MAX_HTML {
        return h;
    }
    let mut end = MAX_HTML;
    while !h.is_char_boundary(end) {
        end -= 1;
    }
    format!("{}<p>\u{2026}</p>", &h[..end])
}

fn attr(tag: &str, name: &str) -> Option<String> {
    let lower = tag.to_ascii_lowercase();
    let mut from = 0;
    while let Some(i) = lower[from..].find(name) {
        let at = from + i;
        let before_ok = at == 0 || lower.as_bytes()[at - 1].is_ascii_whitespace();
        let rest = tag[at + name.len()..].trim_start();
        if before_ok && rest.starts_with('=') {
            let v = rest[1..].trim_start();
            return Some(match v.chars().next()? {
                q @ ('"' | '\'') => v[1..].split(q).next()?.to_string(),
                _ => v.split(|c: char| c.is_whitespace() || c == '>').next()?.to_string(),
            });
        }
        from = at + name.len();
    }
    None
}

/// The feed address a web page advertises (<link rel="alternate" type="application/rss+xml" href=..>).
pub fn discover(html: &str, base: &str) -> Option<String> {
    let lower = html.to_ascii_lowercase();
    let mut from = 0;
    let base = url::Url::parse(base).ok()?;
    while let Some(i) = lower[from..].find("<link") {
        let start = from + i;
        let end = lower[start..].find('>').map(|j| start + j)?;
        let tag = &html[start..end];
        from = end;
        let rel = attr(tag, "rel").unwrap_or_default().to_ascii_lowercase();
        let ty = attr(tag, "type").unwrap_or_default().to_ascii_lowercase();
        if rel.split_whitespace().any(|r| r == "alternate") && (ty.contains("rss") || ty.contains("atom")) {
            if let Some(h) = attr(tag, "href") {
                if let Ok(u) = base.join(&decode_entities(h.trim())) {
                    return Some(u.to_string());
                }
            }
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    const RSS: &str = r#"<?xml version="1.0"?><rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/" xmlns:dc="http://purl.org/dc/elements/1.1/"><channel><title>Daily &amp; News</title>
      <item><title>First</title><link>https://e.com/1</link><guid>g1</guid><pubDate>Tue, 10 Jun 2025 04:00:00 +0200</pubDate><description><![CDATA[<p>Hello <b>world</b></p><script>x()</script>]]></description></item>
      <item><title>Second</title><link>https://e.com/2</link><dc:date>2025-06-11T10:00:00Z</dc:date><description>Plain &amp;amp; simple</description></item>
      <item><link>https://e.com/3</link><description>No title here</description></item></channel></rss>"#;

    #[test]
    fn parses_rss() {
        let p = parse(RSS.as_bytes()).unwrap();
        assert_eq!(p.title, "Daily & News");
        assert_eq!(p.items.len(), 3);
        assert_eq!(p.items[0].guid, "g1");
        assert_eq!(p.items[0].text, "Hello world");
        let h = p.items[0].html.as_deref().unwrap();
        assert!(h.contains("<b>world</b>") && !h.contains("script"));
        assert_eq!(p.items[0].ts, Some(cd::days_from_civil(2025, 6, 10) * 86400 + 2 * 3600));
        assert_eq!(p.items[1].guid, "https://e.com/2", "no guid: the link is used");
        assert_eq!(p.items[1].text, "Plain & simple");
        assert!(p.items[1].html.is_none());
        assert_eq!(p.items[1].ts, Some(cd::days_from_civil(2025, 6, 11) * 86400 + 10 * 3600));
        assert_eq!(p.items[2].title, "No title here", "no title: the start of the text");
    }

    #[test]
    fn attached_pictures_are_put_in_front_of_the_text() {
        let x = r#"<?xml version="1.0"?><rss version="2.0" xmlns:media="http://search.yahoo.com/mrss/"><channel><title>P</title>
          <item><title>A</title><guid>a</guid><description>Plain text</description><media:thumbnail url="https://img.e.com/a.jpg?x=1&amp;y=2"/></item>
          <item><title>B</title><guid>b</guid><description><![CDATA[<p>Has <img src="https://img.e.com/b.png"> inline</p>]]></description><enclosure url="https://img.e.com/other.jpg" type="image/jpeg"/></item>
          <item><title>C</title><guid>c</guid><description>No picture</description><enclosure url="https://e.com/a.mp3" type="audio/mpeg"/></item></channel></rss>"#;
        let p = parse(x.as_bytes()).unwrap();
        let a = p.items[0].html.as_deref().unwrap();
        assert!(a.starts_with("<p><img src=\"https://img.e.com/a.jpg?x=1&amp;y=2\"></p>") && a.contains("Plain text"));
        assert!(!p.items[1].html.as_deref().unwrap().contains("other.jpg"), "a picture already in the text is not added twice");
        assert!(p.items[2].html.is_none());
    }

    #[test]
    fn parses_atom_and_rdf() {
        let atom = r#"<feed xmlns="http://www.w3.org/2005/Atom"><title>Blog</title>
          <entry><title type="html">A &lt;b&gt;bold&lt;/b&gt; day</title><id>urn:1</id><updated>2025-01-02T03:04:05Z</updated>
            <link rel="self" href="https://b.com/self"/><link rel="alternate" href="https://b.com/post"/><summary>Short</summary>
            <content type="xhtml"><div xmlns="http://www.w3.org/1999/xhtml"><p>Body</p></div></content></entry></feed>"#;
        let p = parse(atom.as_bytes()).unwrap();
        assert_eq!((p.title.as_str(), p.items.len()), ("Blog", 1));
        let i = &p.items[0];
        assert_eq!((i.guid.as_str(), i.link.as_str()), ("urn:1", "https://b.com/post"));
        assert_eq!(i.title, "A bold day");
        assert!(i.html.as_deref().unwrap().contains("<p>Body</p>"));
        assert_eq!(i.ts, Some(cd::days_from_civil(2025, 1, 2) * 86400 + 3 * 3600 + 4 * 60 + 5));
        let rdf = r#"<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns="http://purl.org/rss/1.0/"><channel><title>Old</title></channel><item><title>T</title><link>https://o.com/t</link></item></rdf:RDF>"#;
        let p = parse(rdf.as_bytes()).unwrap();
        assert_eq!((p.title.as_str(), p.items.len()), ("Old", 1));
    }

    #[test]
    fn rejects_pages_that_are_not_feeds() {
        assert!(parse(b"<html><body>hi</body></html>").is_err());
        assert!(parse(b"not xml at all").is_err());
        assert!(parse(b"").is_err());
    }

    #[test]
    fn dates() {
        let d = cd::days_from_civil(2002, 10, 2) * 86400 + 13 * 3600;
        assert_eq!(parse_date("Wed, 02 Oct 2002 13:00:00 GMT"), Some(d));
        assert_eq!(parse_date("Wed, 02 Oct 2002 15:00:00 +0200"), Some(d));
        assert_eq!(parse_date("2 Oct 02 08:00 EST"), Some(d));
        assert_eq!(parse_date("2002-10-02T13:00:00Z"), Some(d));
        assert_eq!(parse_date("2002-10-02"), Some(cd::days_from_civil(2002, 10, 2) * 86400));
        assert_eq!(parse_date("yesterday"), None);
    }

    #[test]
    fn urls_are_tidied_and_checked() {
        assert_eq!(normalize_url(" example.com/feed ").unwrap(), "https://example.com/feed");
        assert_eq!(normalize_url("feed://example.com/a.xml").unwrap(), "https://example.com/a.xml");
        assert!(normalize_url("ftp://example.com").is_err());
        assert!(normalize_url("javascript:alert(1)").is_err());
        assert!(normalize_url("   ").is_err());
    }

    #[test]
    fn finds_the_feed_a_page_advertises() {
        let page = r#"<html><head><link rel="stylesheet" href="s.css"><link rel='alternate' type='application/atom+xml' title="x" href="/feeds/all.atom.xml"></head></html>"#;
        assert_eq!(discover(page, "https://site.org/blog/").as_deref(), Some("https://site.org/feeds/all.atom.xml"));
        assert_eq!(discover("<html></html>", "https://site.org/"), None);
    }

    #[test]
    fn item_ids_are_stable_and_differ_per_feed() {
        assert_eq!(uid_for("https://a/f", "g"), uid_for("https://a/f", "g"));
        assert_ne!(uid_for("https://a/f", "g"), uid_for("https://b/f", "g"));
        assert_ne!(uid_for("https://a/f", "g1"), uid_for("https://a/f", "g2"));
    }
}
