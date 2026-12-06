use crate::archive::{normalize_archive_path, resolve_relative_archive_path, EpubArchive};
use omniview_core::AppError;
use roxmltree::{Document, Node};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EpubSpineItem {
    pub index: usize,
    pub id: String,
    pub href: String,
    pub media_type: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EpubTocItem {
    pub title: String,
    pub level: u16,
    pub spine_index: usize,
    pub fragment: Option<String>,
    pub href: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EpubPackage {
    pub title: String,
    pub author: String,
    pub language: String,
    pub page_progression: String,
    pub spine: Vec<EpubSpineItem>,
    pub toc: Vec<EpubTocItem>,
}

#[derive(Debug, Clone)]
struct ManifestEntry {
    href: String,
    media_type: String,
    properties: String,
}

pub fn parse_epub_package(archive: &EpubArchive) -> Result<EpubPackage, AppError> {
    if archive.has_entry("META-INF/encryption.xml") {
        if let Ok(enc_bytes) = archive.read_entry("META-INF/encryption.xml") {
            if let Ok(enc_text) = std::str::from_utf8(&enc_bytes) {
                if enc_text.contains("EncryptedData") {
                    return Err(AppError::unsupported_format());
                }
            }
        }
    }

    let container_bytes = archive
        .read_entry("META-INF/container.xml")
        .map_err(|_| AppError::corrupted_document("missing META-INF/container.xml"))?;
    let container_xml = std::str::from_utf8(&container_bytes)
        .map_err(|_| AppError::corrupted_document("container.xml is not valid UTF-8"))?;
    let container_doc = Document::parse(container_xml)
        .map_err(|e| AppError::corrupted_document(format!("parse container.xml: {e}")))?;

    let opf_raw_path = container_doc
        .descendants()
        .find(|n| n.is_element() && n.tag_name().name() == "rootfile")
        .and_then(|n| n.attribute("full-path"))
        .ok_or_else(|| AppError::corrupted_document("missing rootfile full-path"))?;

    let opf_path = normalize_archive_path(opf_raw_path)
        .ok_or_else(|| AppError::corrupted_document("invalid rootfile path"))?;
    let opf_bytes = archive
        .read_entry(&opf_path)
        .map_err(|_| AppError::corrupted_document("missing OPF package document"))?;
    let opf_xml = std::str::from_utf8(&opf_bytes)
        .map_err(|_| AppError::corrupted_document("OPF is not valid UTF-8"))?;
    let opf_doc = Document::parse(opf_xml)
        .map_err(|e| AppError::corrupted_document(format!("parse OPF: {e}")))?;

    let mut title = String::new();
    let mut author = String::new();
    let mut language = String::new();

    if let Some(meta_node) = opf_doc
        .descendants()
        .find(|n| n.is_element() && n.tag_name().name() == "metadata")
    {
        for child in meta_node.descendants().filter(|n| n.is_element()) {
            let local = child.tag_name().name();
            if local == "title" && title.is_empty() {
                if let Some(txt) = child.text() {
                    title = txt.trim().to_string();
                }
            } else if local == "creator" && author.is_empty() {
                if let Some(txt) = child.text() {
                    author = txt.trim().to_string();
                }
            } else if local == "language" && language.is_empty() {
                if let Some(txt) = child.text() {
                    language = txt.trim().to_string();
                }
            }
        }
    }

    let mut manifest: HashMap<String, ManifestEntry> = HashMap::new();
    let mut nav_href: Option<String> = None;
    let mut ncx_id_fallback: Option<String> = None;

    for item in opf_doc
        .descendants()
        .filter(|n| n.is_element() && n.tag_name().name() == "item")
    {
        let Some(id) = item.attribute("id") else {
            continue;
        };
        let Some(raw_href) = item.attribute("href") else {
            continue;
        };
        let Some(resolved_href) = resolve_relative_archive_path(&opf_path, raw_href) else {
            continue;
        };
        let media_type = item.attribute("media-type").unwrap_or("").to_string();
        let properties = item.attribute("properties").unwrap_or("").to_string();
        if nav_href.is_none() && properties.split_whitespace().any(|p| p == "nav") {
            nav_href = Some(resolved_href.clone());
        }
        if ncx_id_fallback.is_none() && media_type == "application/x-dtbncx+xml" {
            ncx_id_fallback = Some(id.to_string());
        }
        manifest.insert(
            id.to_string(),
            ManifestEntry {
                href: resolved_href,
                media_type,
                properties,
            },
        );
    }

    let spine_node = opf_doc
        .descendants()
        .find(|n| n.is_element() && n.tag_name().name() == "spine")
        .ok_or_else(|| AppError::corrupted_document("OPF missing spine element"))?;

    let page_progression = match spine_node.attribute("page-progression-direction") {
        Some(dir) if dir.eq_ignore_ascii_case("rtl") => "rtl".to_string(),
        _ => "ltr".to_string(),
    };

    let mut spine = Vec::new();
    let mut path_to_spine: HashMap<String, usize> = HashMap::new();

    for itemref in spine_node
        .children()
        .filter(|n| n.is_element() && n.tag_name().name() == "itemref")
    {
        let Some(idref) = itemref.attribute("idref") else {
            continue;
        };
        let Some(entry) = manifest.get(idref) else {
            continue;
        };
        let index = spine.len();
        path_to_spine
            .entry(entry.href.to_ascii_lowercase())
            .or_insert(index);
        spine.push(EpubSpineItem {
            index,
            id: idref.to_string(),
            href: entry.href.clone(),
            media_type: entry.media_type.clone(),
        });
    }

    if spine.is_empty() {
        return Err(AppError::corrupted_document("EPUB spine has zero chapters"));
    }

    let mut toc = Vec::new();
    if let Some(ref nav_path) = nav_href {
        if let Ok(bytes) = archive.read_entry(nav_path) {
            if let Ok(xml) = std::str::from_utf8(&bytes) {
                toc = parse_epub3_nav(xml, nav_path, &path_to_spine);
            }
        }
    }

    if toc.is_empty() {
        let ncx_id = spine_node
            .attribute("toc")
            .map(|s| s.to_string())
            .or(ncx_id_fallback);
        if let Some(id) = ncx_id {
            if let Some(entry) = manifest.get(&id) {
                if let Ok(bytes) = archive.read_entry(&entry.href) {
                    if let Ok(xml) = std::str::from_utf8(&bytes) {
                        toc = parse_epub2_ncx(xml, &entry.href, &path_to_spine);
                    }
                }
            }
        }
    }

    if toc.is_empty() {
        for item in &spine {
            toc.push(EpubTocItem {
                title: item.id.clone(),
                level: 1,
                spine_index: item.index,
                fragment: None,
                href: item.href.clone(),
            });
        }
    }

    let _ = manifest.values().map(|m| &m.properties);

    Ok(EpubPackage {
        title,
        author,
        language,
        page_progression,
        spine,
        toc,
    })
}

fn split_href_and_fragment(base_file: &str, raw_href: &str) -> Option<(String, Option<String>)> {
    let (path_part, frag) = match raw_href.split_once('#') {
        Some((p, f)) => (
            p,
            if f.trim().is_empty() {
                None
            } else {
                Some(f.trim().to_string())
            },
        ),
        None => (raw_href, None),
    };
    let resolved = resolve_relative_archive_path(base_file, path_part)?;
    Some((resolved, frag))
}

fn parse_epub3_nav(
    xml: &str,
    nav_path: &str,
    path_to_spine: &HashMap<String, usize>,
) -> Vec<EpubTocItem> {
    let Ok(doc) = Document::parse(xml) else {
        return Vec::new();
    };
    let toc_nav = doc
        .descendants()
        .find(|n| {
            n.is_element()
                && n.tag_name().name() == "nav"
                && n.attributes()
                    .any(|a| a.name() == "type" && a.value() == "toc")
        })
        .or_else(|| {
            doc.descendants()
                .find(|n| n.is_element() && n.tag_name().name() == "nav")
        });
    let Some(nav) = toc_nav else {
        return Vec::new();
    };

    let mut out = Vec::new();
    if let Some(root_ol) = nav
        .children()
        .find(|n| n.is_element() && n.tag_name().name() == "ol")
    {
        walk_nav_ol(root_ol, 1, nav_path, path_to_spine, &mut out);
    }
    out
}

fn walk_nav_ol(
    ol: Node<'_, '_>,
    level: u16,
    nav_path: &str,
    path_to_spine: &HashMap<String, usize>,
    out: &mut Vec<EpubTocItem>,
) {
    for li in ol
        .children()
        .filter(|n| n.is_element() && n.tag_name().name() == "li")
    {
        if let Some(a) = li
            .children()
            .find(|n| n.is_element() && n.tag_name().name() == "a")
        {
            if let Some(href) = a.attribute("href") {
                if let Some((resolved, fragment)) = split_href_and_fragment(nav_path, href) {
                    if let Some(&spine_index) = path_to_spine.get(&resolved.to_ascii_lowercase()) {
                        let label = collect_text(a);
                        if !label.is_empty() {
                            out.push(EpubTocItem {
                                title: label,
                                level,
                                spine_index,
                                fragment,
                                href: resolved,
                            });
                        }
                    }
                }
            }
        }
        for sub_ol in li
            .children()
            .filter(|n| n.is_element() && n.tag_name().name() == "ol")
        {
            walk_nav_ol(sub_ol, level + 1, nav_path, path_to_spine, out);
        }
    }
}

fn parse_epub2_ncx(
    xml: &str,
    ncx_path: &str,
    path_to_spine: &HashMap<String, usize>,
) -> Vec<EpubTocItem> {
    let Ok(doc) = Document::parse(xml) else {
        return Vec::new();
    };
    let Some(nav_map) = doc
        .descendants()
        .find(|n| n.is_element() && n.tag_name().name() == "navMap")
    else {
        return Vec::new();
    };
    let mut out = Vec::new();
    walk_ncx_children(nav_map, 1, ncx_path, path_to_spine, &mut out);
    out
}

fn walk_ncx_children(
    parent: Node<'_, '_>,
    level: u16,
    ncx_path: &str,
    path_to_spine: &HashMap<String, usize>,
    out: &mut Vec<EpubTocItem>,
) {
    for np in parent
        .children()
        .filter(|n| n.is_element() && n.tag_name().name() == "navPoint")
    {
        let label = np
            .children()
            .find(|n| n.is_element() && n.tag_name().name() == "navLabel")
            .map(collect_text)
            .unwrap_or_default();
        let src = np
            .children()
            .find(|n| n.is_element() && n.tag_name().name() == "content")
            .and_then(|n| n.attribute("src"));

        if let Some(raw_src) = src {
            if let Some((resolved, fragment)) = split_href_and_fragment(ncx_path, raw_src) {
                if let Some(&spine_index) = path_to_spine.get(&resolved.to_ascii_lowercase()) {
                    if !label.is_empty() {
                        out.push(EpubTocItem {
                            title: label,
                            level,
                            spine_index,
                            fragment,
                            href: resolved,
                        });
                    }
                }
            }
        }
        walk_ncx_children(np, level + 1, ncx_path, path_to_spine, out);
    }
}

fn collect_text(node: Node<'_, '_>) -> String {
    let mut parts = Vec::new();
    for desc in node.descendants() {
        if desc.is_text() {
            if let Some(t) = desc.text() {
                let trimmed = t.trim();
                if !trimmed.is_empty() {
                    parts.push(trimmed);
                }
            }
        }
    }
    parts.join(" ")
}
