use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum Provider {
    Gmail,
    Outlook,
    Yahoo,
    GenericImap,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProviderConfig {
    pub imap_host: &'static str,
    pub imap_port: u16,
    pub smtp_host: &'static str,
    pub smtp_port: u16,
    pub auth_url: &'static str,
    pub token_url: &'static str,
    pub scopes: &'static [&'static str],
}

impl Provider {
    /// Guess the provider from an email address domain.
    pub fn from_email(email: &str) -> Provider {
        let domain = email.rsplit('@').next().unwrap_or("").to_ascii_lowercase();
        match domain.as_str() {
            "gmail.com" | "googlemail.com" => Provider::Gmail,
            "outlook.com" | "hotmail.com" | "live.com" | "msn.com" => Provider::Outlook,
            "yahoo.com" | "ymail.com" | "rocketmail.com" => Provider::Yahoo,
            _ => Provider::GenericImap,
        }
    }

    /// OAuth2 + server presets. `None` for generic IMAP (needs manual setup).
    pub fn config(self) -> Option<ProviderConfig> {
        match self {
            Provider::Gmail => Some(ProviderConfig {
                imap_host: "imap.gmail.com",
                imap_port: 993,
                smtp_host: "smtp.gmail.com",
                smtp_port: 465,
                auth_url: "https://accounts.google.com/o/oauth2/v2/auth",
                token_url: "https://oauth2.googleapis.com/token",
                scopes: &["https://mail.google.com/", "https://www.googleapis.com/auth/calendar.events", "openid", "email"],
            }),
            Provider::Outlook => Some(ProviderConfig {
                imap_host: "outlook.office365.com",
                imap_port: 993,
                smtp_host: "smtp.office365.com",
                smtp_port: 587,
                auth_url: "https://login.microsoftonline.com/common/oauth2/v2.0/authorize",
                token_url: "https://login.microsoftonline.com/common/oauth2/v2.0/token",
                scopes: &[
                    "https://outlook.office.com/IMAP.AccessAsUser.All",
                    "https://outlook.office.com/SMTP.Send",
                    "offline_access",
                    "openid",
                    "email",
                ],
            }),
            Provider::Yahoo => Some(ProviderConfig {
                imap_host: "imap.mail.yahoo.com",
                imap_port: 993,
                smtp_host: "smtp.mail.yahoo.com",
                smtp_port: 465,
                auth_url: "https://api.login.yahoo.com/oauth2/request_auth",
                token_url: "https://api.login.yahoo.com/oauth2/get_token",
                scopes: &["mail-w", "openid", "email"],
            }),
            Provider::GenericImap => None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_providers() {
        assert_eq!(Provider::from_email("a@gmail.com"), Provider::Gmail);
        assert_eq!(Provider::from_email("A@Hotmail.COM"), Provider::Outlook);
        assert_eq!(Provider::from_email("a@ymail.com"), Provider::Yahoo);
        assert_eq!(Provider::from_email("a@company.org"), Provider::GenericImap);
    }

    #[test]
    fn generic_has_no_preset() {
        assert!(Provider::GenericImap.config().is_none());
        assert_eq!(Provider::Gmail.config().unwrap().imap_port, 993);
    }
}

/// Outlook: the mail resource. Used to ask for a mail token explicitly, because a refresh token that
/// has also been consented for Graph would otherwise hand out a Graph token.
pub const OUTLOOK_MAIL_SCOPE: &str =
    "https://outlook.office.com/IMAP.AccessAsUser.All https://outlook.office.com/SMTP.Send offline_access";

/// Outlook: calendar consent is asked in its own sign-in. Microsoft is happiest with one resource per request.
pub const OUTLOOK_CALENDAR_SIGNIN_SCOPES: &[&str] =
    &["https://graph.microsoft.com/Calendars.ReadWrite", "offline_access", "openid", "email"];
