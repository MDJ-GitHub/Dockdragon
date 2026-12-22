use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum Folder {
    Inbox,
    Sent,
    Spam,
    Trash,
    Other,
}

/// Map a server folder to our standard folders. Special-use attributes
/// (RFC 6154, e.g. "\\Sent") win over names because names are localized.
pub fn classify(name: &str, attrs: &[&str]) -> Folder {
    for a in attrs {
        match a.to_ascii_lowercase().as_str() {
            "\\sent" => return Folder::Sent,
            "\\junk" => return Folder::Spam,
            "\\trash" => return Folder::Trash,
            _ => {}
        }
    }
    let n = name.to_ascii_lowercase();
    let leaf = n.rsplit(['/', '.']).next().unwrap_or(&n);
    if n == "inbox" {
        return Folder::Inbox;
    }
    match leaf {
        "sent" | "sent mail" | "sent items" | "sent messages" => Folder::Sent,
        "spam" | "junk" | "junk email" | "junk e-mail" | "bulk mail" => Folder::Spam,
        "trash" | "deleted items" | "deleted messages" | "bin" => Folder::Trash,
        _ => Folder::Other,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn gmail_names() {
        assert_eq!(classify("INBOX", &[]), Folder::Inbox);
        assert_eq!(classify("[Gmail]/Sent Mail", &[]), Folder::Sent);
        assert_eq!(classify("[Gmail]/Spam", &[]), Folder::Spam);
        assert_eq!(classify("[Gmail]/Trash", &[]), Folder::Trash);
        assert_eq!(classify("[Gmail]/Drafts", &[]), Folder::Other);
    }

    #[test]
    fn outlook_and_yahoo_names() {
        assert_eq!(classify("Sent Items", &[]), Folder::Sent);
        assert_eq!(classify("Junk Email", &[]), Folder::Spam);
        assert_eq!(classify("Deleted Items", &[]), Folder::Trash);
        assert_eq!(classify("Bulk Mail", &[]), Folder::Spam);
    }

    #[test]
    fn attributes_beat_names() {
        assert_eq!(classify("Gesendet", &["\\Sent"]), Folder::Sent);
        assert_eq!(classify("Papierkorb", &["\\Trash"]), Folder::Trash);
        assert_eq!(classify("Unerwünscht", &["\\Junk"]), Folder::Spam);
    }
}
