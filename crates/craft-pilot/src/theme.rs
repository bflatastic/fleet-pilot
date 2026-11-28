//! Design system: palettes, typography, spacing and egui style.

use egui::epaint::text::VariationCoords;
use egui::{
    Color32, CornerRadius, FontData, FontDefinitions, FontFamily, FontId, Margin, Shadow, Stroke, TextStyle, Theme, Ui,
};

pub struct Palette {
    pub bg: Color32,
    pub sidebar: Color32,
    pub surface: Color32,
    pub surface_hover: Color32,
    pub raised: Color32,
    pub border: Color32,
    pub border_strong: Color32,
    pub text: Color32,
    pub muted: Color32,
    pub faint: Color32,
    pub accent: Color32,
    pub accent_soft: Color32,
    pub on_accent: Color32,
    pub success: Color32,
    pub warning: Color32,
    pub danger: Color32,
    pub info: Color32,
    pub code_bg: Color32,
}

const fn rgb(r: u8, g: u8, b: u8) -> Color32 {
    Color32::from_rgb(r, g, b)
}

pub const DARK: Palette = Palette {
    bg: rgb(32, 31, 29),
    sidebar: rgb(26, 25, 24),
    surface: rgb(40, 38, 36),
    surface_hover: rgb(48, 46, 43),
    raised: rgb(45, 43, 40),
    border: rgb(58, 55, 51),
    border_strong: rgb(78, 74, 69),
    text: rgb(237, 233, 226),
    muted: rgb(171, 164, 155),
    faint: rgb(120, 114, 107),
    accent: rgb(201, 115, 82),
    accent_soft: Color32::from_rgba_premultiplied(48, 27, 19, 60),
    on_accent: rgb(255, 250, 245),
    success: rgb(132, 168, 112),
    warning: rgb(214, 163, 84),
    danger: rgb(214, 106, 92),
    info: rgb(131, 160, 199),
    code_bg: rgb(28, 27, 25),
};

pub const LIGHT: Palette = Palette {
    bg: rgb(247, 244, 239),
    sidebar: rgb(239, 235, 228),
    surface: rgb(253, 252, 250),
    surface_hover: rgb(244, 240, 233),
    raised: rgb(255, 255, 255),
    border: rgb(227, 221, 211),
    border_strong: rgb(207, 199, 187),
    text: rgb(38, 35, 31),
    muted: rgb(107, 101, 93),
    faint: rgb(154, 147, 138),
    accent: rgb(178, 94, 62),
    accent_soft: Color32::from_rgba_premultiplied(28, 15, 10, 40),
    on_accent: rgb(255, 252, 248),
    success: rgb(86, 132, 70),
    warning: rgb(176, 124, 40),
    danger: rgb(182, 74, 62),
    info: rgb(74, 111, 165),
    code_bg: rgb(241, 237, 230),
};

pub fn pal(ui: &Ui) -> &'static Palette {
    if ui.visuals().dark_mode { &DARK } else { &LIGHT }
}

pub fn pal_ctx(ctx: &egui::Context) -> &'static Palette {
    if ctx.theme() == Theme::Dark { &DARK } else { &LIGHT }
}

/// Spacing scale (px).
pub mod space {
    pub const SM: f32 = 8.0;
    pub const LG: f32 = 16.0;
}

pub const RADIUS_SM: u8 = 6;
pub const RADIUS: u8 = 8;
pub const RADIUS_LG: u8 = 12;

pub const SEMIBOLD: &str = "semibold";
pub const DISPLAY: &str = "display";
pub const ICONS: &str = "icons";

pub fn semibold(size: f32) -> FontId {
    FontId::new(size, FontFamily::Name(SEMIBOLD.into()))
}
pub fn display(size: f32) -> FontId {
    FontId::new(size, FontFamily::Name(DISPLAY.into()))
}
pub fn body(size: f32) -> FontId {
    FontId::new(size, FontFamily::Proportional)
}
pub fn mono(size: f32) -> FontId {
    FontId::new(size, FontFamily::Monospace)
}
pub fn icon_font(size: f32) -> FontId {
    FontId::new(size, FontFamily::Name(ICONS.into()))
}

/// Typeface choices. All ship with Windows 10/11, so nothing is bundled or downloaded;
/// egui's default fonts remain as fallbacks for missing files and extra glyphs.
fn system_font(files: &[&str], coords: &[(&str, f32)]) -> Option<FontData> {
    let dir = std::env::var("WINDIR")
        .map(|w| std::path::PathBuf::from(w).join("Fonts"))
        .ok()?;
    let bytes = files.iter().find_map(|f| std::fs::read(dir.join(f)).ok())?;
    let mut data = FontData::from_owned(bytes);
    data.tweak.coords = VariationCoords::new(coords.iter().copied());
    Some(data)
}

pub fn install_fonts(ctx: &egui::Context) {
    let mut fonts = FontDefinitions::default();
    let defaults_prop = fonts
        .families
        .get(&FontFamily::Proportional)
        .cloned()
        .unwrap_or_default();
    let defaults_mono = fonts.families.get(&FontFamily::Monospace).cloned().unwrap_or_default();

    let mut family = |faces: Vec<(&str, Option<FontData>)>, fallback: &[String]| -> Vec<String> {
        let mut list = Vec::new();
        for (key, data) in faces {
            if let Some(d) = data {
                fonts.font_data.insert(key.to_string(), d.into());
                list.push(key.to_string());
            }
        }
        list.extend(fallback.iter().cloned());
        list
    };
    let symbols = system_font(&["seguisym.ttf"], &[]);
    let body_list = family(
        vec![
            (
                "cp-body",
                system_font(&["SegUIVar.ttf", "segoeui.ttf"], &[("wght", 400.0), ("opsz", 10.5)]),
            ),
            ("cp-symbols", symbols),
        ],
        &defaults_prop,
    );
    let semibold_list = family(
        vec![(
            "cp-semibold",
            system_font(&["SegUIVar.ttf", "seguisb.ttf"], &[("wght", 600.0), ("opsz", 10.5)]),
        )],
        &body_list,
    );
    let display_list = family(
        vec![(
            "cp-display",
            system_font(&["SitkaVF.ttf", "georgia.ttf"], &[("wght", 500.0), ("opsz", 27.0)]),
        )],
        &semibold_list,
    );
    let icon_list = family(
        vec![("cp-icons", system_font(&["SegoeIcons.ttf", "segmdl2.ttf"], &[]))],
        &body_list,
    );
    let mono_list = family(
        vec![(
            "cp-mono",
            system_font(&["CascadiaMono.ttf", "consola.ttf"], &[("wght", 400.0)]),
        )],
        &defaults_mono,
    );

    fonts.families.insert(FontFamily::Proportional, body_list);
    fonts.families.insert(FontFamily::Monospace, mono_list);
    fonts.families.insert(FontFamily::Name(SEMIBOLD.into()), semibold_list);
    fonts.families.insert(FontFamily::Name(DISPLAY.into()), display_list);
    fonts.families.insert(FontFamily::Name(ICONS.into()), icon_list);
    ctx.set_fonts(fonts);
}

fn style_for(p: &Palette, dark: bool) -> egui::Style {
    let mut style = egui::Style {
        text_styles: [
            (TextStyle::Small, body(12.0)),
            (TextStyle::Body, body(14.0)),
            (TextStyle::Button, body(13.5)),
            (TextStyle::Heading, display(22.0)),
            (TextStyle::Monospace, mono(12.5)),
        ]
        .into(),
        ..Default::default()
    };
    style.animation_time = 0.14;
    let s = &mut style.spacing;
    s.item_spacing = egui::vec2(8.0, 6.0);
    s.button_padding = egui::vec2(10.0, 5.0);
    s.interact_size = egui::vec2(28.0, 28.0);
    s.window_margin = Margin::same(16);
    s.menu_margin = Margin::same(6);
    s.combo_height = 320.0;
    s.text_edit_width = 260.0;
    s.scroll.bar_width = 8.0;
    s.scroll.floating = true;

    let mut v = if dark {
        egui::Visuals::dark()
    } else {
        egui::Visuals::light()
    };
    v.dark_mode = dark;
    v.panel_fill = p.bg;
    v.window_fill = p.raised;
    v.window_stroke = Stroke::new(1.0, p.border);
    v.window_corner_radius = CornerRadius::same(RADIUS_LG);
    v.menu_corner_radius = CornerRadius::same(RADIUS);
    v.window_shadow = Shadow {
        offset: [0, 8],
        blur: 28,
        spread: 0,
        color: Color32::from_black_alpha(if dark { 110 } else { 40 }),
    };
    v.popup_shadow = Shadow {
        offset: [0, 4],
        blur: 16,
        spread: 0,
        color: Color32::from_black_alpha(if dark { 90 } else { 30 }),
    };
    v.extreme_bg_color = if dark { p.code_bg } else { p.raised };
    v.text_edit_bg_color = Some(if dark { p.code_bg } else { p.raised });
    v.faint_bg_color = p.surface;
    v.code_bg_color = p.code_bg;
    v.hyperlink_color = p.accent;
    v.warn_fg_color = p.warning;
    v.error_fg_color = p.danger;
    v.override_text_color = None;
    v.selection.bg_fill = p.accent.gamma_multiply(0.35);
    v.selection.stroke = Stroke::new(1.0, p.accent);
    v.striped = false;
    v.button_frame = true;
    v.indent_has_left_vline = false;

    let radius = CornerRadius::same(RADIUS);
    let w = &mut v.widgets;
    w.noninteractive.bg_fill = p.surface;
    w.noninteractive.weak_bg_fill = p.surface;
    w.noninteractive.bg_stroke = Stroke::new(1.0, p.border);
    w.noninteractive.fg_stroke = Stroke::new(1.0, p.text);
    w.noninteractive.corner_radius = radius;
    for (state, fill, stroke, fg) in [
        (&mut w.inactive, p.raised, p.border, p.text),
        (&mut w.hovered, p.surface_hover, p.border_strong, p.text),
        (&mut w.active, p.surface_hover, p.accent, p.text),
        (&mut w.open, p.surface_hover, p.border_strong, p.text),
    ] {
        state.bg_fill = fill;
        state.weak_bg_fill = fill;
        state.bg_stroke = Stroke::new(1.0, stroke);
        state.fg_stroke = Stroke::new(1.0, fg);
        state.corner_radius = radius;
        state.expansion = 0.0;
    }
    style.visuals = v;
    style
}

pub fn install_styles(ctx: &egui::Context) {
    ctx.set_style_of(Theme::Dark, style_for(&DARK, true));
    ctx.set_style_of(Theme::Light, style_for(&LIGHT, false));
}

pub fn apply_theme_preference(ctx: &egui::Context, theme: &str) {
    ctx.set_theme(match theme {
        "light" => egui::ThemePreference::Light,
        "system" => egui::ThemePreference::System,
        _ => egui::ThemePreference::Dark,
    });
}
