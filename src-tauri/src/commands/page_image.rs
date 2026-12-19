//! Reader page export. `pageImagePng` hands a cached page to the WebView as PNG
//! bytes for the clipboard; `pageImageBytes` hands over the file as stored, which
//! the WebView writes to the location the user picks in the save dialog.
//!
//! The clipboard write happens in the WebView (`ClipboardItem`), not through
//! `tauri-plugin-clipboard-manager`, because the plugin cannot write images on
//! Android or iOS. Browsers only take `image/png` there, so other formats are
//! transcoded here; PNG sources pass through untouched.

use image::{codecs::png::PngEncoder, ExtendedColorType, ImageEncoder, ImageFormat, ImageReader};
use std::path::Path;
use tauri::ipc::Response;

/// Decoder limits for page transcoding. Long-strip pages are tall, so height gets
/// more room than width; `image`'s default allocation cap still bounds memory.
const MAX_PAGE_WIDTH: u32 = 8_192;
const MAX_PAGE_HEIGHT: u32 = 32_768;

fn png_bytes(source: &Path) -> Result<Vec<u8>, String> {
    let mut reader = ImageReader::open(source)
        .map_err(|e| format!("cannot open page: {e}"))?
        .with_guessed_format()
        .map_err(|e| format!("cannot read page: {e}"))?;
    if reader.format() == Some(ImageFormat::Png) {
        return std::fs::read(source).map_err(|e| format!("cannot read page: {e}"));
    }
    let mut limits = image::Limits::default();
    limits.max_image_width = Some(MAX_PAGE_WIDTH);
    limits.max_image_height = Some(MAX_PAGE_HEIGHT);
    reader.limits(limits);
    let rgba = reader.decode().map_err(|e| format!("cannot decode page: {e}"))?.into_rgba8();
    let mut out = Vec::new();
    PngEncoder::new(&mut out)
        .write_image(rgba.as_raw(), rgba.width(), rgba.height(), ExtendedColorType::Rgba8)
        .map_err(|e| format!("cannot encode page as PNG: {e}"))?;
    Ok(out)
}

/// The cached page at `path` (inside the data root) as PNG bytes.
#[tauri::command(rename = "pageImagePng")]
pub async fn page_image_png(path: String) -> Result<Response, String> {
    let source = crate::paths::resolve_in_root(&path)?;
    let bytes = tokio::task::spawn_blocking(move || png_bytes(&source))
        .await
        .map_err(|e| format!("page transcode task failed: {e}"))??;
    Ok(Response::new(bytes))
}

/// The cached page at `path` (inside the data root) as stored on disk.
#[tauri::command(rename = "pageImageBytes")]
pub async fn page_image_bytes(path: String) -> Result<Response, String> {
    let source = crate::paths::resolve_in_root(&path)?;
    let bytes = tokio::fs::read(&source).await.map_err(|e| format!("cannot read page: {e}"))?;
    Ok(Response::new(bytes))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn png_bytes_transcodes_and_passes_png_through() {
        let scratch = Path::new(env!("CARGO_MANIFEST_DIR")).join("target");
        std::fs::create_dir_all(&scratch).unwrap();
        let dir = tempfile::tempdir_in(&scratch).unwrap();
        let img = image::RgbImage::from_pixel(3, 2, image::Rgb([200, 10, 10]));
        let jpg = dir.path().join("p.jpg");
        img.save(&jpg).unwrap();
        let out = png_bytes(&jpg).unwrap();
        let decoded = image::load_from_memory_with_format(&out, ImageFormat::Png).unwrap();
        assert_eq!((decoded.width(), decoded.height()), (3, 2));

        let png = dir.path().join("p.png");
        img.save(&png).unwrap();
        assert_eq!(png_bytes(&png).unwrap(), std::fs::read(&png).unwrap());
    }
}
