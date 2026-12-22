//! The saved accounts: <data dir>/accounts.json. Refresh tokens are stored
//! protected (see secret.rs), never in plain text on Windows.
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::{oauth::random_string, secret};

/// Accounts with a user name and password have provider "imap" or "pop3".
pub fn is_password_provider(provider: &str) -> bool {
    matches!(provider, "imap" | "pop3")
}

/// Where a classic password account connects. Only accounts with provider "imap" or "pop3" have it.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct ServerSettings {
    /// The login name; empty means "the e-mail address".
    pub username: String,
    /// The incoming mail server: an IMAP server for an "imap" account, a POP3 server for a "pop3" account
    /// (the field names stay "imap_*" so accounts saved earlier still load).
    pub imap_host: String,
    pub imap_port: u16,
    /// "ssl" (encrypted from the start, usually port 993 for IMAP / 995 for POP3) or "starttls" (usually 143 / 110).
    pub imap_security: String,
    pub smtp_host: String,
    pub smtp_port: u16,
    /// "ssl" (usually 465) or "starttls" (usually 587).
    pub smtp_security: String,
    /// POP3 only: remove each message from the server once it is stored here (otherwise a copy is left there).
    #[serde(default)]
    pub pop_delete: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Account {
    pub id: String,
    pub provider: String,
    pub email: String,
    /// Protected, base64. For an OAuth account the refresh token; for a password ("imap") account the password.
    pub refresh_token: String,
    #[serde(default)]
    pub server: Option<ServerSettings>,
}

impl Account {
    /// The name to log in with.
    pub fn login_name(&self) -> String {
        match &self.server {
            Some(s) if !s.username.trim().is_empty() => s.username.trim().to_string(),
            _ => self.email.clone(),
        }
    }
}

pub struct AccountStore {
    path: PathBuf,
    accounts: Vec<Account>,
}

impl AccountStore {
    pub fn load(dir: &Path) -> Self {
        let path = dir.join("accounts.json");
        let accounts = std::fs::read_to_string(&path)
            .ok()
            .and_then(|t| serde_json::from_str(&t).ok())
            .unwrap_or_default();
        AccountStore { path, accounts }
    }

    pub fn list(&self) -> &[Account] {
        &self.accounts
    }

    /// Adds the account, or replaces the token of the same provider+email.
    pub fn add_or_replace(&mut self, provider: &str, email: &str, refresh_token: &str) -> Result<String, String> {
        let protected = secret::protect_str(refresh_token)?;
        let id = match self.accounts.iter_mut().find(|a| a.provider == provider && a.email.eq_ignore_ascii_case(email)) {
            Some(a) => {
                a.refresh_token = protected;
                a.id.clone()
            }
            None => {
                let id = random_string(12);
                self.accounts.push(Account { id: id.clone(), provider: provider.into(), email: email.into(), refresh_token: protected, server: None });
                id
            }
        };
        self.save()?;
        Ok(id)
    }

    /// Saves a password account (`provider` is "imap" or "pop3"). With `id` it changes that account (a `None`
    /// password keeps the saved one; its provider stays); without, it adds one (a password is required) or
    /// replaces the account of the same kind with the same address.
    pub fn save_password_account(&mut self, provider: &str, id: Option<&str>, email: &str, password: Option<&str>, server: ServerSettings) -> Result<String, String> {
        if !is_password_provider(provider) {
            return Err("unknown account type".into());
        }
        let protected = password.map(secret::protect_str).transpose()?;
        let found = match id {
            Some(id) => Some(self.accounts.iter().position(|a| a.id == id && is_password_provider(&a.provider)).ok_or("unknown account")?),
            None => self.accounts.iter().position(|a| a.provider == provider && a.email.eq_ignore_ascii_case(email)),
        };
        let out = match found {
            Some(i) => {
                let a = &mut self.accounts[i];
                if let Some(p) = protected {
                    a.refresh_token = p;
                }
                a.server = Some(server);
                a.id.clone()
            }
            None => {
                let p = protected.ok_or("enter the password")?;
                let id = random_string(12);
                self.accounts.push(Account { id: id.clone(), provider: provider.into(), email: email.into(), refresh_token: p, server: Some(server) });
                id
            }
        };
        self.save()?;
        Ok(out)
    }

    pub fn account(&self, id: &str) -> Option<&Account> {
        self.accounts.iter().find(|a| a.id == id)
    }

    pub fn remove(&mut self, id: &str) -> bool {
        let before = self.accounts.len();
        self.accounts.retain(|a| a.id != id);
        let removed = self.accounts.len() != before;
        if removed {
            let _ = self.save();
        }
        removed
    }

    pub fn refresh_token(&self, id: &str) -> Option<String> {
        let a = self.accounts.iter().find(|a| a.id == id)?;
        secret::unprotect_str(&a.refresh_token).ok()
    }

    fn save(&self) -> Result<(), String> {
        let tmp = self.path.with_extension("json.tmp");
        let text = serde_json::to_string_pretty(&self.accounts).map_err(|e| e.to_string())?;
        std::fs::write(&tmp, text).map_err(|e| e.to_string())?;
        std::fs::rename(&tmp, &self.path).map_err(|e| e.to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("mailcore-{name}-{}", random_string(8)));
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn add_list_replace_remove_and_reload() {
        let dir = temp_dir("store");
        let mut s = AccountStore::load(&dir);
        let id = s.add_or_replace("gmail", "Me@Gmail.com", "rt1").unwrap();
        let again = s.add_or_replace("gmail", "me@gmail.com", "rt2").unwrap();
        assert_eq!(id, again);
        assert_eq!(s.list().len(), 1);
        assert_eq!(s.refresh_token(&id).as_deref(), Some("rt2"));
        let reloaded = AccountStore::load(&dir);
        assert_eq!(reloaded.list().len(), 1);
        assert_eq!(reloaded.refresh_token(&id).as_deref(), Some("rt2"));
        let mut s = reloaded;
        assert!(s.remove(&id));
        assert!(AccountStore::load(&dir).list().is_empty());
    }

    #[test]
    fn password_accounts_keep_their_server_settings_and_password() {
        let dir = temp_dir("store-pw");
        let mut s = AccountStore::load(&dir);
        let srv = ServerSettings { username: "".into(), imap_host: "imap.x.org".into(), imap_port: 993, imap_security: "ssl".into(), smtp_host: "smtp.x.org".into(), smtp_port: 587, smtp_security: "starttls".into(), pop_delete: false };
        assert!(s.save_password_account("imap", None, "me@x.org", None, srv.clone()).is_err(), "a new account needs a password");
        let id = s.save_password_account("imap", None, "me@x.org", Some("pw1"), srv.clone()).unwrap();
        assert_eq!(s.refresh_token(&id).as_deref(), Some("pw1"));
        assert_eq!(s.account(&id).unwrap().login_name(), "me@x.org");
        // change the login name and keep the password
        let mut srv2 = srv.clone();
        srv2.username = "me".into();
        assert_eq!(s.save_password_account("imap", Some(&id), "me@x.org", None, srv2).unwrap(), id);
        assert_eq!(s.account(&id).unwrap().login_name(), "me");
        assert_eq!(s.refresh_token(&id).as_deref(), Some("pw1"));
        // the same address again replaces instead of adding
        assert_eq!(s.save_password_account("imap", None, "ME@x.org", Some("pw2"), srv.clone()).unwrap(), id);
        assert_eq!(s.list().len(), 1);
        assert_eq!(AccountStore::load(&dir).refresh_token(&id).as_deref(), Some("pw2"));
        // an OAuth account is not touched by id lookups of password accounts
        let o = s.add_or_replace("gmail", "a@gmail.com", "rt").unwrap();
        assert!(s.save_password_account("imap", Some(&o), "a@gmail.com", Some("x"), ServerSettings::default()).is_err());
    }

    #[test]
    fn pop3_accounts_are_separate_from_imap_accounts_and_keep_their_delete_choice() {
        let dir = temp_dir("store-pop");
        let mut s = AccountStore::load(&dir);
        let srv = ServerSettings { imap_host: "pop.x.org".into(), imap_port: 995, imap_security: "ssl".into(), smtp_host: "smtp.x.org".into(), smtp_port: 465, smtp_security: "ssl".into(), pop_delete: true, ..Default::default() };
        let imap = s.save_password_account("imap", None, "me@x.org", Some("a"), srv.clone()).unwrap();
        let pop = s.save_password_account("pop3", None, "me@x.org", Some("b"), srv.clone()).unwrap();
        assert_ne!(imap, pop, "the same address can be added once per protocol");
        assert_eq!(s.account(&pop).unwrap().provider, "pop3");
        // editing keeps the protocol
        s.save_password_account("imap", Some(&pop), "me@x.org", None, srv).unwrap();
        assert_eq!(s.account(&pop).unwrap().provider, "pop3");
        let reloaded = AccountStore::load(&dir);
        assert!(reloaded.account(&pop).unwrap().server.as_ref().unwrap().pop_delete);
        assert!(s.save_password_account("gmail", None, "a@x.org", Some("x"), ServerSettings::default()).is_err());
    }
}
