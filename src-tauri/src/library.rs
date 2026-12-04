//! UI Library: collections of images, links and notes; any collection can become a Claude skill.

use crate::accounts::{new_id, slugify};
use crate::store::{read_json, write_json_atomic, P};
use crate::types::*;
use base64::Engine;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

const GENERATED: &str = ".euphoria-generated";

static LIB: Mutex<Option<Library>> = Mutex::new(None);

fn file() -> PathBuf {
    P.library.join("library.json")
}

fn note(title: &str, tag: &str, n: Option<&str>) -> LibItem {
    LibItem { id: new_id(), kind: "note".into(), title: title.into(), note: n.map(str::to_string), tags: vec![tag.into()], added_at: now_ms(), ..Default::default() }
}

fn seeds() -> Vec<(&'static str, &'static str, &'static str, Vec<LibItem>)> {
    let bg = [
        "Felt texture", "Fluted glass", "Thermal gradients", "Water ripples", "Speckled graphite", "Single-hue landscapes", "Blueprint grids", "Halftone",
        "Grainy gradients", "Grass texture", "Dithered images", "Paper texture", "Contour lines", "Cloud sky", "Pixel mosaics", "Lens distortion",
        "Stippled gradients", "Square-dot grids", "Blurred photos", "Iridescent shapes", "Impressionist paintings", "ASCII and pixels",
    ];
    let fx = [
        "Liquid cursor reveal", "3D page flythrough", "Object click momentum", "Particle disintegration", "Genie scroll", "3D product flip", "Hyperspace tunnel",
        "Clip-path reveal", "Cylinder carousel", "Agentic build",
    ];
    vec![
        (
            "Textures & grain",
            "Effects that stop a UI from feeling flat (Tenbin-style).",
            "euphoria-20261203172038.png",
            vec![
                note("Film grain", "grain", Some("Fine, irregular black-and-white dots across the scene.")),
                note("Stochastic noise", "grain", Some("Random pixel intensity variations that create a gritty texture.")),
                note("Volumetric lighting", "light", Some("The soft illuminated atmosphere behind the object.")),
                note("Particle dust", "particles", Some("Larger floating dots surrounding the 3D object.")),
                note("Dithering", "dither", Some("Pixel-based shading and tonal transitions.")),
            ],
        ),
        (
            "22 backgrounds — less flat",
            "Backgrounds that make designs less flat. Add an image or link to each one as you find examples.",
            "euphoria-20261203171103.png",
            bg.iter().map(|t| note(t, "background", None)).collect(),
        ),
        ("10 website effects — not AI slop", "Website effects that do not feel like AI slop.", "euphoria-20261203171309.png", fx.iter().map(|t| note(t, "effect", None)).collect()),
    ]
}

fn ext_of(p: &Path) -> String {
    p.extension().map(|e| format!(".{}", e.to_string_lossy().to_lowercase())).unwrap_or_default()
}

pub fn load_library() {
    let f = file();
    let lib = if f.exists() {
        read_json(&f).and_then(|v| serde_json::from_value(v).ok()).unwrap_or(Library { version: 1, collections: vec![] })
    } else {
        let mut lib = Library { version: 1, collections: vec![] };
        let ref_dir = P.home.join("Documents").join("Amber").join("assets");
        for (name, description, image, mut items) in seeds() {
            let src = ref_dir.join(image);
            if src.exists() {
                let file = format!("{}{}", new_id(), ext_of(&src));
                if fs::copy(&src, P.library_assets.join(&file)).is_ok() {
                    items.insert(0, LibItem { id: new_id(), kind: "image".into(), title: "Reference list".into(), file: Some(file), tags: vec!["source".into()], added_at: now_ms(), ..Default::default() });
                }
            }
            lib.collections.push(LibCollection { id: new_id(), name: name.into(), description: Some(description.into()), items, claude_ref: false, created_at: now_ms(), pinned: None });
        }
        let _ = write_json_atomic(&f, &lib);
        lib
    };
    *LIB.lock().unwrap() = Some(lib);
}

pub fn get_library() -> Library {
    LIB.lock().unwrap().clone().unwrap_or(Library { version: 1, collections: vec![] })
}

/// Change the library and save it.
fn edit<R>(f: impl FnOnce(&mut Library) -> Result<R, String>) -> Result<R, String> {
    let mut g = LIB.lock().unwrap();
    let lib = g.get_or_insert(Library { version: 1, collections: vec![] });
    let r = f(lib)?;
    write_json_atomic(&file(), lib)?;
    Ok(r)
}

fn col<'a>(lib: &'a mut Library, id: &str) -> Result<&'a mut LibCollection, String> {
    lib.collections.iter_mut().find(|c| c.id == id).ok_or_else(|| "Collection not found".to_string())
}

/// Rewrite the collection's skill if it is shared with Claude.
fn refresh_ref(c: &LibCollection) -> Result<(), String> {
    if c.claude_ref {
        write_ref_skill(c)?;
    }
    Ok(())
}

pub fn add_collection(name: &str, description: Option<String>) -> Result<LibCollection, String> {
    edit(|lib| {
        let n = name.trim();
        let c = LibCollection {
            id: new_id(),
            name: if n.is_empty() { "Untitled".into() } else { n.into() },
            description: Some(description.unwrap_or_default()),
            items: vec![],
            claude_ref: false,
            created_at: now_ms(),
            pinned: None,
        };
        lib.collections.push(c.clone());
        Ok(c)
    })
}

pub fn update_collection(id: &str, p: &Json) -> Result<(), String> {
    let (old_skill, c) = edit(|lib| {
        let c = col(lib, id)?;
        let old = c.claude_ref.then(|| skill_name(c));
        // only name, description and pinned can change here
        let allowed: JsonMap = p.as_object().into_iter().flatten().filter(|(k, _)| matches!(k.as_str(), "name" | "description" | "pinned")).map(|(k, v)| (k.clone(), v.clone())).collect();
        *c = patch(c, &Json::Object(allowed), &[])?;
        Ok((old, c.clone()))
    })?;
    if c.claude_ref {
        if let Some(old) = old_skill.filter(|o| *o != skill_name(&c)) {
            remove_ref_skill(&old);
        }
        write_ref_skill(&c)?;
    }
    Ok(())
}

pub fn delete_collection(id: &str) -> Result<(), String> {
    let (c, unused) = edit(|lib| {
        let c = col(lib, id)?.clone();
        lib.collections.retain(|x| x.id != id);
        let used: Vec<String> = lib.collections.iter().flat_map(|x| x.items.iter().filter_map(|i| i.file.clone())).collect();
        let unused: Vec<String> = c.items.iter().filter_map(|i| i.file.clone()).filter(|f| !used.contains(f)).collect();
        Ok((c, unused))
    })?;
    if c.claude_ref {
        remove_ref_skill(&skill_name(&c));
    }
    for f in unused {
        let _ = fs::remove_file(P.library_assets.join(f));
    }
    Ok(())
}

const IMG_EXT: [&str; 8] = [".png", ".jpg", ".jpeg", ".gif", ".webp", ".avif", ".svg", ".bmp"];

pub fn add_images(collection_id: &str, files: &[String]) -> Result<Vec<LibItem>, String> {
    let c = edit(|lib| {
        let c = col(lib, collection_id)?;
        let mut added = vec![];
        for src in files {
            let src = Path::new(src);
            let ext = ext_of(src);
            if !IMG_EXT.contains(&ext.as_str()) || !src.exists() {
                continue;
            }
            let file = format!("{}{ext}", new_id());
            fs::copy(src, P.library_assets.join(&file)).map_err(|e| e.to_string())?;
            let title = src.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
            let it = LibItem { id: new_id(), kind: "image".into(), title, file: Some(file), tags: vec![], added_at: now_ms(), ..Default::default() };
            c.items.insert(0, it.clone());
            added.push(it);
        }
        Ok((c.clone(), added))
    })?;
    refresh_ref(&c.0)?;
    Ok(c.1)
}

pub fn add_image_data(collection_id: &str, data_url: &str, title: Option<String>) -> Result<LibItem, String> {
    let re = regex::Regex::new(r"^data:image/(png|jpe?g|gif|webp|avif|bmp|svg\+xml);base64,(.+)$").unwrap();
    let m = re.captures(data_url).ok_or("Not an image")?;
    let ext = match &m[1] {
        "jpeg" => "jpg",
        "svg+xml" => "svg",
        e => e,
    };
    let bytes = base64::engine::general_purpose::STANDARD.decode(m[2].trim()).map_err(|_| "Not an image")?;
    let (c, it) = edit(|lib| {
        let c = col(lib, collection_id)?;
        let file = format!("{}.{ext}", new_id());
        fs::write(P.library_assets.join(&file), &bytes).map_err(|e| e.to_string())?;
        let it = LibItem { id: new_id(), kind: "image".into(), title: title.unwrap_or_else(|| "Pasted image".into()), file: Some(file), tags: vec![], added_at: now_ms(), ..Default::default() };
        c.items.insert(0, it.clone());
        Ok((c.clone(), it))
    })?;
    refresh_ref(&c)?;
    Ok(it)
}

pub fn add_item(collection_id: &str, item: &Json) -> Result<LibItem, String> {
    let mut v = item.clone();
    if let Some(o) = v.as_object_mut() {
        o.insert("id".into(), new_id().into());
        o.insert("addedAt".into(), now_ms().into());
        o.entry("tags").or_insert(Json::Array(vec![]));
    }
    let it: LibItem = serde_json::from_value(v).map_err(|e| e.to_string())?;
    let c = edit(|lib| {
        let c = col(lib, collection_id)?;
        c.items.insert(0, it.clone());
        Ok(c.clone())
    })?;
    refresh_ref(&c)?;
    Ok(it)
}

pub fn update_item(collection_id: &str, item_id: &str, p: &Json) -> Result<(), String> {
    let c = edit(|lib| {
        let c = col(lib, collection_id)?;
        if let Some(it) = c.items.iter_mut().find(|i| i.id == item_id) {
            *it = patch(it, p, &["id"])?;
        }
        Ok(c.clone())
    })?;
    refresh_ref(&c)
}

pub fn delete_item(collection_id: &str, item_id: &str) -> Result<(), String> {
    let (c, orphan) = edit(|lib| {
        let c = col(lib, collection_id)?;
        let it = c.items.iter().find(|i| i.id == item_id).cloned();
        c.items.retain(|i| i.id != item_id);
        let c = c.clone();
        let orphan = it.and_then(|i| i.file).filter(|f| !lib.collections.iter().any(|x| x.items.iter().any(|i| i.file.as_ref() == Some(f))));
        Ok((c, orphan))
    })?;
    if let Some(f) = orphan {
        let _ = fs::remove_file(P.library_assets.join(f));
    }
    refresh_ref(&c)
}

pub fn move_item(from_id: &str, to_id: &str, item_id: &str) -> Result<(), String> {
    if from_id == to_id {
        return Ok(());
    }
    let moved = edit(|lib| {
        col(lib, to_id)?;
        let from = col(lib, from_id)?;
        let Some(pos) = from.items.iter().position(|i| i.id == item_id) else { return Ok(None) };
        let it = from.items.remove(pos);
        let from = from.clone();
        let to = col(lib, to_id)?;
        to.items.insert(0, it);
        Ok(Some((from, to.clone())))
    })?;
    if let Some((from, to)) = moved {
        refresh_ref(&from)?;
        refresh_ref(&to)?;
    }
    Ok(())
}

pub fn asset_path(file: &str) -> PathBuf {
    let base = Path::new(file).file_name().map(|f| f.to_os_string()).unwrap_or_default();
    P.library_assets.join(base)
}

/* ---------- Claude reference skill ---------- */

pub fn skill_name(c: &LibCollection) -> String {
    format!("ui-ref-{}", slugify(&c.name))
}

pub fn ref_paths(c: &LibCollection) -> Vec<String> {
    c.items.iter().filter(|i| i.kind == "image").filter_map(|i| i.file.as_ref()).map(|f| asset_path(f).to_string_lossy().into_owned()).collect()
}

fn write_ref_skill(c: &LibCollection) -> Result<(), String> {
    let name = skill_name(c);
    let dir = P.hub_skills.join(&name);
    if dir.exists() && !dir.join(GENERATED).exists() {
        return Err(format!("A hand-made skill called {name} already exists."));
    }
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let imgs: Vec<&LibItem> = c.items.iter().filter(|i| i.kind == "image" && i.file.is_some()).collect();
    let links: Vec<&LibItem> = c.items.iter().filter(|i| i.kind == "link" && i.url.as_ref().is_some_and(|u| !u.is_empty())).collect();
    let notes: Vec<&LibItem> = c.items.iter().filter(|i| i.kind == "note").collect();
    let tags = |i: &LibItem| if i.tags.is_empty() { String::new() } else { format!(" _({})_", i.tags.join(", ")) };
    let note_of = |i: &LibItem| i.note.as_ref().filter(|n| !n.is_empty()).map(|n| format!(" — {n}")).unwrap_or_default();
    let cname = c.name.replace('"', "'");
    let mut lines = vec![
        "---".to_string(),
        format!("name: {name}"),
        format!(
            "description: UI reference library \"{cname}\" from Euphoria ({} images, {} links, {} notes). Use when designing, styling or reviewing UI that should follow the \"{cname}\" look; open the listed images to study them before writing UI code.",
            imgs.len(),
            links.len(),
            notes.len()
        ),
        "---".into(),
        String::new(),
        format!("# UI reference: {}", c.name),
        String::new(),
        c.description.as_ref().filter(|d| !d.is_empty()).map(|d| format!("{d}\n")).unwrap_or_default(),
        "This collection is curated by the user in Euphoria's UI Library. Before designing:".into(),
        "1. Read every image below (they are local files) and note texture, palette, type, spacing and motion.".into(),
        "2. Open the links when you need to see a live effect.".into(),
        "3. Treat the notes as the vocabulary the user wants (match names like \"film grain\" or \"fluted glass\" exactly).".into(),
        String::new(),
    ];
    if !imgs.is_empty() {
        lines.extend(["## Images".to_string(), String::new()]);
        for i in &imgs {
            lines.push(format!("- **{}**{}{}  \n  `{}`", i.title, tags(i), note_of(i), asset_path(i.file.as_ref().unwrap()).display()));
        }
        lines.push(String::new());
    }
    if !links.is_empty() {
        lines.extend(["## Links".to_string(), String::new()]);
        for i in &links {
            let url = i.url.clone().unwrap_or_default();
            let title = if i.title.is_empty() { url.clone() } else { i.title.clone() };
            lines.push(format!("- [{title}]({url}){}{}", tags(i), note_of(i)));
        }
        lines.push(String::new());
    }
    if !notes.is_empty() {
        lines.extend(["## Techniques and notes".to_string(), String::new()]);
        for i in &notes {
            lines.push(format!("- **{}**{}{}", i.title, tags(i), note_of(i)));
        }
        lines.push(String::new());
    }
    fs::write(dir.join("SKILL.md"), lines.join("\n")).map_err(|e| e.to_string())?;
    fs::write(dir.join(GENERATED), format!("collection={}\n", c.id)).map_err(|e| e.to_string())
}

fn remove_ref_skill(name: &str) {
    let dir = P.hub_skills.join(name);
    if dir.join(GENERATED).exists() {
        let _ = fs::remove_dir_all(dir);
    }
}

pub fn set_claude_ref(id: &str, on: bool) -> Result<(), String> {
    let c = get_library().collections.into_iter().find(|c| c.id == id).ok_or("Collection not found")?;
    if on {
        write_ref_skill(&c)?;
    } else {
        remove_ref_skill(&skill_name(&c));
    }
    edit(|lib| {
        col(lib, id)?.claude_ref = on;
        Ok(())
    })
}
