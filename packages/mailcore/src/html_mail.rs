//! Turns a raw mail into readable text and a sanitized HTML version.
//! The HTML is cleaned here (scripts, event handlers, dangerous links removed) and is shown
//! by the page inside a sandboxed frame with no script and no network, so even a sanitizer
//! mistake cannot run code. Remote images are blocked until the user asks for them.
use std::collections::{HashMap, HashSet};

use base64::{engine::general_purpose::STANDARD, Engine};
use mailparse::{MailHeaderMap, ParsedMail};

use crate::mail_sync::html_to_text;

pub struct Extracted {
    pub text: String,
    pub html: Option<String>,
    pub attachments: Vec<AttachmentInfo>,
}

#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct AttachmentInfo {
    pub index: usize,
    pub name: String,
    pub mime: String,
    pub size: usize,
}

fn decode_words(s: &str) -> String {
    mailparse::parse_header(format!("X: {s}").as_bytes()).map(|(h, _)| h.get_value()).unwrap_or_else(|_| s.to_string())
}

fn attachment_name(m: &ParsedMail) -> Option<String> {
    let d = m.get_content_disposition();
    d.params.get("filename").cloned().or_else(|| m.ctype.params.get("name").cloned()).map(|n| decode_words(&n))
}

/// Is this part a file the user should be able to save (not the mail body, not a picture shown inline)?
fn is_attachment(m: &ParsedMail) -> bool {
    let mime = m.ctype.mimetype.to_ascii_lowercase();
    if mime == "message/rfc822" {
        return true;
    }
    if !m.subparts.is_empty() || mime.starts_with("multipart/") {
        return false;
    }
    if matches!(m.get_content_disposition().disposition, mailparse::DispositionType::Attachment) {
        return true;
    }
    let inline_picture = mime.starts_with("image/") && m.headers.get_first_value("Content-ID").is_some();
    attachment_name(m).is_some() && !inline_picture
}

/// The decoded bytes of a part. For parts that are not base64/quoted-printable the line break
/// before the next boundary belongs to the boundary, not to the file.
fn part_bytes(p: &ParsedMail) -> Vec<u8> {
    let mut b = p.get_body_raw().unwrap_or_default();
    let enc = p.headers.get_first_value("Content-Transfer-Encoding").unwrap_or_default().to_ascii_lowercase();
    if matches!(enc.trim(), "" | "7bit" | "8bit" | "binary") {
        if b.ends_with(b"\r\n") {
            b.truncate(b.len() - 2);
        } else if b.ends_with(b"\n") {
            b.truncate(b.len() - 1);
        }
    }
    b
}

fn walk<'a>(m: &'a ParsedMail<'a>, out: &mut Vec<&'a ParsedMail<'a>>) {
    if is_attachment(m) {
        out.push(m);
    }
    for p in &m.subparts {
        walk(p, out);
    }
}

pub fn list_attachments(raw: &[u8]) -> Vec<AttachmentInfo> {
    let Ok(mail) = mailparse::parse_mail(raw) else { return vec![] };
    let mut parts = vec![];
    walk(&mail, &mut parts);
    parts
        .iter()
        .enumerate()
        .map(|(index, p)| AttachmentInfo {
            index,
            name: attachment_name(p).unwrap_or_else(|| if p.ctype.mimetype.eq_ignore_ascii_case("message/rfc822") { "message.eml".into() } else { "attachment".into() }),
            mime: p.ctype.mimetype.clone(),
            size: part_bytes(p).len(),
        })
        .collect()
}

/// (name, mime type, bytes) of the attachment with this index (as numbered by `list_attachments`).
pub fn extract_attachment(raw: &[u8], index: usize) -> Option<(String, String, Vec<u8>)> {
    let mail = mailparse::parse_mail(raw).ok()?;
    let mut parts = vec![];
    walk(&mail, &mut parts);
    let p = parts.get(index)?;
    let name = attachment_name(p).unwrap_or_else(|| "attachment".into());
    Some((name, p.ctype.mimetype.clone(), part_bytes(p)))
}

const MAX_HTML: usize = 1_000_000;
const MAX_TEXT: usize = 200 * 1024;
const MAX_INLINE_IMAGE: usize = 3_000_000;

fn find(m: &ParsedMail, mime: &str) -> Option<String> {
    if m.ctype.mimetype.eq_ignore_ascii_case(mime) {
        return m.get_body().ok();
    }
    m.subparts.iter().find_map(|p| find(p, mime))
}

/// Images embedded in the mail itself (Content-ID), as data: URLs.
fn collect_cids(m: &ParsedMail, out: &mut HashMap<String, String>) {
    let mime = m.ctype.mimetype.to_ascii_lowercase();
    if mime.starts_with("image/") {
        if let Some(id) = m.headers.get_first_value("Content-ID") {
            let id = id.trim().trim_start_matches('<').trim_end_matches('>').to_string();
            if let Ok(bytes) = m.get_body_raw() {
                if !id.is_empty() && bytes.len() <= MAX_INLINE_IMAGE {
                    out.insert(id, format!("data:{mime};base64,{}", STANDARD.encode(bytes)));
                }
            }
        }
    }
    for p in &m.subparts {
        collect_cids(p, out);
    }
}

fn builder() -> ammonia::Builder<'static> {
    let mut b = ammonia::Builder::default();
    b.clean_content_tags(HashSet::from(["script"]))
        .add_tags(["style", "font"])
        .add_generic_attributes([
            "style", "class", "dir", "align", "valign", "bgcolor", "color", "width", "height", "border", "cellpadding",
            "cellspacing", "colspan", "rowspan", "face", "size", "background",
        ])
        .url_schemes(HashSet::from(["http", "https", "mailto"]))
        .link_rel(Some("noopener noreferrer"))
        .set_tag_attribute_value("a", "target", "_blank")
        .strip_comments(true);
    b
}

/// Cleans mail HTML. `cids` maps Content-IDs to data: URLs for embedded images.
pub fn sanitize(html: &str, cids: &HashMap<String, String>) -> String {
    let mut h = html.chars().take(MAX_HTML).collect::<String>();
    // cid: is not an allowed URL scheme: route through a placeholder host and swap it afterwards.
    for id in cids.keys() {
        h = h.replace(&format!("cid:{id}"), &format!("https://cid.invalid/{id}"));
    }
    let mut clean = builder().clean(&h).to_string();
    for (id, data) in cids {
        clean = clean.replace(&format!("https://cid.invalid/{id}"), data);
    }
    clean
}

pub fn extract(raw: &[u8]) -> Extracted {
    let Ok(mail) = mailparse::parse_mail(raw) else {
        return Extracted { text: String::from_utf8_lossy(raw).chars().take(MAX_TEXT).collect(), html: None, attachments: vec![] };
    };
    let plain = find(&mail, "text/plain");
    let html = find(&mail, "text/html");
    let (text, html) = match html {
        Some(h) => {
            let mut cids = HashMap::new();
            collect_cids(&mail, &mut cids);
            (plain.unwrap_or_else(|| html_to_text(&h)), Some(sanitize(&h, &cids)))
        }
        None => (plain.unwrap_or_default(), None),
    };
    Extracted { text: text.chars().take(MAX_TEXT).collect::<String>().trim().to_string(), html, attachments: list_attachments(raw) }
}

/// A picture address from the HTML (`&amp;` undone), when it points to the internet.
/// Addresses without a scheme (`//host/x.png`) are https.
fn remote_url(raw: &str) -> Option<String> {
    let u = raw.trim().replace("&amp;", "&");
    if u.starts_with("https://") || u.starts_with("http://") {
        Some(u)
    } else if u.starts_with("//") {
        Some(format!("https:{u}"))
    } else {
        None
    }
}

/// Where the remote pictures of the (cleaned) HTML are: (start, end, address), in order.
/// Looks at `src="..."`, `background="..."` and CSS `url(...)` (style attributes and <style>).
fn image_spans(html: &str) -> Vec<(usize, usize, String)> {
    let mut v: Vec<(usize, usize, String)> = vec![];
    for attr in ["src=\"", "background=\""] {
        let mut from = 0;
        while let Some(i) = html[from..].find(attr) {
            let start = from + i + attr.len();
            let end = start + html[start..].find('"').unwrap_or(html.len() - start);
            if let Some(u) = remote_url(&html[start..end]) {
                v.push((start, end, u));
            }
            from = end;
        }
    }
    let lower = html.to_ascii_lowercase(); // same byte positions as `html`
    let mut from = 0;
    while let Some(i) = lower[from..].find("url(") {
        let mut start = from + i + 4;
        // skip spaces and an opening quote (a plain one, or one written as an entity)
        loop {
            let rest = &html[start..];
            if let Some(c) = rest.chars().next().filter(|c| c.is_whitespace() || *c == '\'' || *c == '"') {
                start += c.len_utf8();
            } else if rest.starts_with("&quot;") {
                start += 6;
            } else if rest.starts_with("&#39;") {
                start += 5;
            } else {
                break;
            }
        }
        let rest = &html[start..];
        let mut len = rest.find(|c: char| c == ')' || c == '"' || c == '\'' || c.is_whitespace()).unwrap_or(rest.len());
        if let Some(q) = rest[..len].find("&quot;").or_else(|| rest[..len].find("&#39;")) {
            len = q;
        }
        let end = start + len;
        if let Some(u) = remote_url(&html[start..end]) {
            v.push((start, end, u));
        }
        from = end.max(from + i + 4);
    }
    v.sort_by_key(|s| s.0);
    let mut last_end = 0;
    v.retain(|s| {
        let keep = s.0 >= last_end;
        if keep {
            last_end = s.1;
        }
        keep
    });
    v
}

/// Does the (cleaned) HTML load pictures from the internet?
pub fn has_remote_images(html: &str) -> bool {
    !image_spans(html).is_empty()
}

/// The distinct remote picture addresses in the (cleaned) HTML, in order, at most `max`.
pub fn remote_image_urls(html: &str, max: usize) -> Vec<String> {
    let mut out: Vec<String> = vec![];
    for (_, _, u) in image_spans(html) {
        if out.len() < max && !out.contains(&u) {
            out.push(u);
        }
    }
    out
}

/// Replaces remote image addresses by the pictures themselves (data: URLs) using `fetch`.
/// Pictures that cannot be fetched are left empty. At most `max` are fetched.
pub fn inline_remote_images<F: Fn(&str) -> Option<String>>(html: &str, fetch: F, max: usize) -> String {
    let mut out = String::with_capacity(html.len());
    let mut last = 0;
    let mut n = 0;
    for (start, end, url) in image_spans(html) {
        out.push_str(&html[last..start]);
        n += 1;
        if n <= max {
            if let Some(data) = fetch(&url) {
                out.push_str(&data);
            }
        }
        last = end;
    }
    out.push_str(&html[last..]);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    const MIXED: &str = "Content-Type: multipart/related; boundary=B\r\n\r\n--B\r\nContent-Type: text/html; charset=utf-8\r\n\r\n\
<html><head><style>.x{color:red}</style><script>alert(1)</script></head><body onload=\"alert(2)\">\
<p class=\"x\" onclick=\"alert(3)\">Hello <b>world</b></p>\
<a href=\"javascript:alert(4)\">bad</a> <a href=\"https://example.com/x?a=1&b=2\">good</a>\
<img src=\"cid:logo@x\"> <img src=\"https://tracker.example/pixel.gif\" onerror=\"alert(5)\">\
<iframe src=\"https://evil.example\"></iframe><form action=\"https://evil\"><input name=a></form>\
</body></html>\r\n--B\r\nContent-Type: image/png\r\nContent-ID: <logo@x>\r\nContent-Transfer-Encoding: base64\r\n\r\niVBORw0KGgo=\r\n--B--\r\n";

    #[test]
    fn html_is_cleaned_and_embedded_images_are_inlined() {
        let e = extract(MIXED.as_bytes());
        let h = e.html.unwrap();
        for bad in ["<script", "alert(", "onload", "onclick", "onerror", "javascript:", "<iframe", "<form", "<input"] {
            assert!(!h.contains(bad), "{bad} survived:\n{h}");
        }
        assert!(h.contains("<style>") && h.contains("color:red"), "styles are kept");
        assert!(h.contains("<b>world</b>") && h.contains("class=\"x\""));
        assert!(h.contains("data:image/png;base64,") && !h.contains("cid:") && !h.contains("cid.invalid"), "embedded image inlined:\n{h}");
        assert!(h.contains("https://example.com/x?a=1&amp;b=2") && h.contains("target=\"_blank\"") && h.contains("noopener"));
        assert!(has_remote_images(&h), "the tracking pixel is a remote image");
        assert!(e.text.contains("Hello world"), "text version exists: {:?}", e.text);
    }

    #[test]
    fn plain_mail_has_no_html() {
        let e = extract(b"Subject: x\r\n\r\njust text");
        assert_eq!((e.text.as_str(), e.html.is_none()), ("just text", true));
    }

    #[test]
    fn lists_distinct_remote_urls() {
        let h = "<img src=\"https://a/1.png\"><img src=\"https://a/1.png\"><img src=\"data:x\"><img src=\"http://b/2?x=1&amp;y=2\">";
        assert_eq!(remote_image_urls(h, 10), ["https://a/1.png", "http://b/2?x=1&y=2"]);
        assert_eq!(remote_image_urls(h, 1), ["https://a/1.png"]);
    }

    #[test]
    fn finds_pictures_in_backgrounds_css_and_scheme_less_addresses() {
        let h = "<table background=\"https://a/bg.png\"><td style=\"background:url(&quot;https://b/1.png&quot;) no-repeat\"><img src=\"//c/2.png\"></table><style>.x{background-image:URL( 'http://d/3.png' )} .y{background:url(data:image/png;base64,AA==)}</style>";
        assert_eq!(remote_image_urls(h, 10), ["https://a/bg.png", "https://b/1.png", "https://c/2.png", "http://d/3.png"]);
        let out = inline_remote_images(h, |u| Some(format!("data:x;{}", u.len())), 10);
        assert!(!has_remote_images(&out), "{out}");
        assert!(out.contains("url(&quot;data:x;") && out.contains("base64,AA=="));
    }

    #[test]
    fn remote_images_are_inlined_on_request() {
        let html = "<img src=\"https://a.example/1.png\"><img src=\"data:image/png;base64,AA==\"><img src=\"https://b.example/2.png?x=1&amp;y=2\">";
        let seen = std::cell::RefCell::new(vec![]);
        let out = inline_remote_images(html, |u| { seen.borrow_mut().push(u.to_string()); if u.contains("a.example") { Some("data:image/png;base64,QQ==".into()) } else { None } }, 5);
        assert_eq!(*seen.borrow(), ["https://a.example/1.png", "https://b.example/2.png?x=1&y=2"]);
        assert!(out.contains("src=\"data:image/png;base64,QQ==\"") && out.contains("src=\"\"") && out.contains("base64,AA=="));
        assert!(!has_remote_images(&out));
        // the limit
        let many = "<img src=\"https://x/1\"><img src=\"https://x/2\"><img src=\"https://x/3\">";
        let n = std::cell::Cell::new(0);
        inline_remote_images(many, |_| { n.set(n.get() + 1); None }, 2);
        assert_eq!(n.get(), 2);
    }

    const WITH_FILES: &str = "Content-Type: multipart/mixed; boundary=M\r\n\r\n--M\r\nContent-Type: multipart/related; boundary=R\r\n\r\n--R\r\nContent-Type: text/html\r\n\r\n<p>Hi</p><img src=\"cid:l@x\">\r\n--R\r\nContent-Type: image/png\r\nContent-ID: <l@x>\r\nContent-Transfer-Encoding: base64\r\n\r\niVBORw0KGgo=\r\n--R--\r\n\
--M\r\nContent-Type: application/pdf; name=\"=?UTF-8?B?UmVjaG51bmcgw5ZsLnBkZg==?=\"\r\nContent-Disposition: attachment; filename=\"=?UTF-8?B?UmVjaG51bmcgw5ZsLnBkZg==?=\"\r\nContent-Transfer-Encoding: base64\r\n\r\nJVBERi0xLjQ=\r\n\
--M\r\nContent-Type: text/plain; name=\"notes.txt\"\r\nContent-Disposition: attachment; filename=\"notes.txt\"\r\n\r\nremember\r\n--M--\r\n";

    #[test]
    fn attachments_are_listed_and_extracted_but_inline_pictures_are_not() {
        let list = list_attachments(WITH_FILES.as_bytes());
        assert_eq!(list.len(), 2, "{list:?}");
        assert_eq!((list[0].index, list[0].name.as_str(), list[0].mime.as_str(), list[0].size), (0, "Rechnung Öl.pdf", "application/pdf", 8));
        assert_eq!((list[1].name.as_str(), list[1].mime.as_str()), ("notes.txt", "text/plain"));
        let (name, mime, bytes) = extract_attachment(WITH_FILES.as_bytes(), 0).unwrap();
        assert_eq!((name.as_str(), mime.as_str(), bytes.as_slice()), ("Rechnung Öl.pdf", "application/pdf", b"%PDF-1.4".as_slice()));
        assert_eq!(extract_attachment(WITH_FILES.as_bytes(), 1).unwrap().2, b"remember");
        assert!(extract_attachment(WITH_FILES.as_bytes(), 2).is_none());
        let e = extract(WITH_FILES.as_bytes());
        assert_eq!(e.attachments.len(), 2);
        assert!(e.html.unwrap().contains("data:image/png;base64,"), "the inline picture is still shown in the mail");
    }
}
