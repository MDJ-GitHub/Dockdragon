//! Saving attachments to the user's Downloads folder safely.
use std::path::{Path, PathBuf};

/// A file name that is safe on Windows and everywhere else: no folders, no odd characters,
/// no reserved device names, not too long.
pub fn sanitize_filename(name: &str) -> String {
    let mut s: String = name
        .chars()
        .map(|c| if c.is_control() || "<>:\"/\\|?*".contains(c) { '_' } else { c })
        .collect();
    s = s.trim().trim_end_matches(['.', ' ']).to_string();
    if s.chars().count() > 120 {
        // keep the extension when cutting
        let ext: String = Path::new(&s).extension().map(|e| format!(".{}", e.to_string_lossy())).unwrap_or_default();
        let ext: String = if ext.chars().count() <= 12 { ext } else { String::new() };
        let stem: String = s.chars().take(110 - ext.chars().count().min(10)).collect();
        s = format!("{stem}{ext}");
    }
    let stem_upper = s.split('.').next().unwrap_or("").to_ascii_uppercase();
    let reserved = ["CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8", "COM9", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9"];
    if s.is_empty() || s == "." || s == ".." {
        return "attachment".into();
    }
    if reserved.contains(&stem_upper.as_str()) {
        s = format!("_{s}");
    }
    s
}

/// `dir/name`, or `dir/name (1).ext`, `(2)`... if the file already exists. Never overwrites.
pub fn unique_path(dir: &Path, name: &str) -> PathBuf {
    let first = dir.join(name);
    if !first.exists() {
        return first;
    }
    let p = Path::new(name);
    let stem = p.file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_else(|| name.to_string());
    let ext = p.extension().map(|e| format!(".{}", e.to_string_lossy())).unwrap_or_default();
    for i in 1..10_000 {
        let c = dir.join(format!("{stem} ({i}){ext}"));
        if !c.exists() {
            return c;
        }
    }
    dir.join(format!("{stem} (copy){ext}"))
}

/// The user's Downloads folder (falls back to a folder inside the data folder).
pub fn downloads_dir(data_dir: &Path) -> PathBuf {
    let home = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME")).map(PathBuf::from);
    match home {
        Some(h) if h.is_dir() => {
            let d = h.join("Downloads");
            if d.is_dir() || std::fs::create_dir_all(&d).is_ok() {
                return d;
            }
            data_dir.join("downloads")
        }
        _ => data_dir.join("downloads"),
    }
}

/// Writes the bytes into `dir` under a safe, unique name; returns the full path.
pub fn save_file(dir: &Path, name: &str, bytes: &[u8]) -> Result<PathBuf, String> {
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let path = unique_path(dir, &sanitize_filename(name));
    std::fs::write(&path, bytes).map_err(|e| e.to_string())?;
    Ok(path)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_are_made_safe() {
        assert_eq!(sanitize_filename("report.pdf"), "report.pdf");
        assert_eq!(sanitize_filename("../../Windows/system32/evil.dll"), ".._.._Windows_system32_evil.dll");
        assert_eq!(sanitize_filename("a<b>c:d\"e|f?g*h.txt"), "a_b_c_d_e_f_g_h.txt");
        assert_eq!(sanitize_filename("CON.txt"), "_CON.txt");
        assert_eq!(sanitize_filename("nul"), "_nul");
        assert_eq!(sanitize_filename("  trailing dots...  "), "trailing dots");
        assert_eq!(sanitize_filename(""), "attachment");
        assert_eq!(sanitize_filename(".."), "attachment");
        let long = format!("{}.pdf", "x".repeat(300));
        let s = sanitize_filename(&long);
        assert!(s.chars().count() <= 120 && s.ends_with(".pdf"), "{s}");
    }

    #[test]
    fn files_are_never_overwritten() {
        let d = std::env::temp_dir().join(format!("mailcore-files-{}", crate::oauth::random_string(8)));
        let a = save_file(&d, "doc.pdf", b"1").unwrap();
        let b = save_file(&d, "doc.pdf", b"2").unwrap();
        let c = save_file(&d, "doc.pdf", b"3").unwrap();
        assert_eq!(a.file_name().unwrap(), "doc.pdf");
        assert_eq!(b.file_name().unwrap(), "doc (1).pdf");
        assert_eq!(c.file_name().unwrap(), "doc (2).pdf");
        assert_eq!(std::fs::read(&a).unwrap(), b"1");
        // a hostile name cannot leave the folder
        let e = save_file(&d, "../../escape.txt", b"x").unwrap();
        assert!(e.starts_with(&d), "{e:?}");
    }
}
