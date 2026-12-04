//! File-system helpers: directory links (junctions on Windows, which need no admin rights;
//! symlinks elsewhere) and path compares.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};

/// A symlink or junction (Rust's `is_symlink` covers both name-surrogate reparse points).
pub fn is_link(p: &Path) -> bool {
    fs::symlink_metadata(p).map(|m| m.file_type().is_symlink()).unwrap_or(false)
}

fn strip_verbatim(p: PathBuf) -> PathBuf {
    let t = p.to_string_lossy();
    if let Some(rest) = t.strip_prefix(r"\\?\UNC\") {
        return PathBuf::from(format!(r"\\{rest}"));
    }
    match t.strip_prefix(r"\\?\").or_else(|| t.strip_prefix(r"\??\")) {
        Some(rest) => PathBuf::from(rest),
        None => p,
    }
}

pub fn link_target(p: &Path) -> Option<PathBuf> {
    let t = strip_verbatim(fs::read_link(p).ok()?);
    Some(if t.is_absolute() { t } else { p.parent().unwrap_or(Path::new("")).join(t) })
}

/// Absolute, without a trailing separator, lower-cased where the file system ignores case
/// (Windows, and macOS by default): for comparing paths.
pub fn norm(p: &Path) -> String {
    let p = strip_verbatim(p.to_path_buf());
    let abs = std::path::absolute(&p).unwrap_or(p);
    let t = abs.to_string_lossy().replace('/', "\\");
    let t = if cfg!(target_os = "linux") { t } else { t.to_lowercase() };
    t.trim_end_matches('\\').to_string()
}

pub fn same_path(a: &Path, b: &Path) -> bool {
    norm(a) == norm(b)
}

/// `p` is `dir` or below it.
pub fn inside(p: &Path, dir: &Path) -> bool {
    let (np, nd) = (norm(p), norm(dir));
    np == nd || np.starts_with(&format!("{nd}\\"))
}

/// `p` is below `dir` (not `dir` itself).
pub fn strictly_inside(p: &Path, dir: &Path) -> bool {
    norm(p).starts_with(&format!("{}\\", norm(dir)))
}

/// Does the link at `p` point at or into `dir`?
pub fn points_into(p: &Path, dir: &Path) -> bool {
    link_target(p).is_some_and(|t| inside(&t, dir))
}

pub fn make_junction(target: &Path, link: &Path) -> io::Result<()> {
    #[cfg(windows)]
    {
        junction::create(target, link)
    }
    #[cfg(not(windows))]
    {
        std::os::unix::fs::symlink(target, link)
    }
}

/// Removes only the link itself (never the target's contents).
pub fn remove_link(p: &Path) -> io::Result<()> {
    fs::remove_dir(p).or_else(|_| fs::remove_file(p))
}

/// Recursive copy; links are recreated as links to the same target (never followed).
pub fn copy_dir(src: &Path, dst: &Path) -> io::Result<()> {
    fs::create_dir_all(dst)?;
    for e in fs::read_dir(src)? {
        let e = e?;
        let from = e.path();
        let to = dst.join(e.file_name());
        let ft = e.file_type()?;
        if ft.is_symlink() {
            let t = link_target(&from).unwrap_or_default();
            if t.is_dir() {
                make_junction(&t, &to)?;
            } else {
                fs::copy(&from, &to)?;
            }
        } else if ft.is_dir() {
            copy_dir(&from, &to)?;
        } else {
            fs::copy(&from, &to)?;
        }
    }
    Ok(())
}

/// Sharing violation, access denied, lock violation: something else holds the file for now.
pub fn is_busy(e: &io::Error) -> bool {
    // Windows: access denied, sharing violation, lock violation. Unix: EBUSY, ETXTBSY.
    let codes: &[i32] = if cfg!(windows) { &[5, 32, 33] } else { &[16, 26] };
    e.raw_os_error().is_some_and(|c| codes.contains(&c)) || e.kind() == io::ErrorKind::PermissionDenied
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;

    #[test]
    fn junctions_are_links_and_removal_keeps_target() {
        let tmp = tempfile::tempdir().unwrap();
        let target = tmp.path().join("target");
        fs::create_dir_all(&target).unwrap();
        fs::write(target.join("f.txt"), "x").unwrap();
        let link = tmp.path().join("link");
        make_junction(&target, &link).unwrap();
        assert!(is_link(&link));
        assert!(!is_link(&target));
        assert!(same_path(&link_target(&link).unwrap(), &target));
        assert!(points_into(&link, tmp.path()));
        assert_eq!(fs::read_to_string(link.join("f.txt")).unwrap(), "x");
        remove_link(&link).unwrap();
        assert!(!link.exists());
        assert!(target.join("f.txt").exists());
        assert!(strictly_inside(&target, tmp.path()));
        assert!(!strictly_inside(tmp.path(), tmp.path()));
    }
}
