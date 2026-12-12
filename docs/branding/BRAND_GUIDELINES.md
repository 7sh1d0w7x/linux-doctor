# LinVisor | Brand Identity V1.0

Date: 2026-12-12
Status: DESIGN CANDIDATE / technical exports generated; brand approval and trademark clearance pending.

## Identity
- Product name: **LinVisor** (capital L and V; no space).
- CLI / proposed package slug: `linvisor` (availability not verified).
- Descriptor: **Evidence-driven Linux diagnostics**.
- Proposed tagline: **Inspect. Understand. Act.**
- Positioning: Linux system inspection, health assessment, explainable findings and suggested remediation. Avoid claims of guaranteed security, automatic repair, compliance or AI capabilities unless verified.
- Voice: precise, calm, technical, accessible to desktop users and administrators. Use evidence before conclusions; distinguish confirmed findings from warnings.

## Symbol
The selected reference combines a stylized penguin (Linux), a hexagon (infrastructure), a pulse trace (diagnosis) and an orbit (system-wide inspection). The SVG artwork is a manually reconstructed interpretation, not pixel-exact tracing. The supplied reference remains unchanged in `01-reference/approved-concept.webp`. The wordmark is built from paths, not a font dependency.

## Color tokens
| Token | Hex | Role |
|---|---|---|
| Midnight navy | #08233E | Light-mode outline, mascot and wordmark |
| Diagnostic blue | #006BD1 | Light-mode wordmark and pulse |
| Scan azure | #0089EF | Orbit |
| Signal amber | #FFB20B | Beak, accent only |
| Snow | #F8FAFC | Mascot face and dark-mode wordmark |
| Dark surface | #0B1728 | Recommended dark background |
| Dark outline | #A8C6E5 | Dark-mode emblem outline |
| Dark mascot | #41698E | Dark-mode mascot body |
| Dark diagnostic blue | #55B5FF | Dark-mode wordmark and pulse |
| Dark scan azure | #39ACFF | Dark-mode orbit |

Use amber as an accent, not as the only indication of warnings. Define status colors separately from the logo; provide textual status labels and contrast testing for actual UI.

## Typography
Recommended UI and documentation: Inter, with system sans-serif fallbacks. Terminal and code: DejaVu Sans Mono or system monospace. These are recommendations only; font binaries are not included. The logo's custom vector lettering is independent of installed fonts.

## Usage
- Primary horizontal logo: README, product site, documentation, reports and desktop headers.
- Standalone icon: application launcher, repository avatar, favicon and compact navigation.
- Light and dark assets: select the version that suits the actual background. Do not simply invert colors.
- Monochrome: black on light, white on dark; print and single-color contexts.
- Micro mark: simplified orbit-free variant at 16–32 px. It sacrifices detail for legibility; use the standard icon at 48 px and above.
- Suggested minimum primary width: 240 px. Below that, prefer the icon alone. Suggested clear space around artwork: at least one-sixth of the emblem height beyond its visible outer edge. These are starting rules, not validated universal thresholds.
- Do not stretch, rotate, add glow or shadows, change the beak/pulse arbitrarily, or place on a busy background.
- Use the exact brand name in prose and accessible alt text.

## Product architecture (proposed)
LinVisor Free / Pro / Business / Enterprise. Do not infer the existence or validation of features from the naming system. Use a single logo with edition text outside the master mark; avoid separate edition mascots or palette changes unless approved.

## Assets
- `01-reference`: original WebP supplied by user.
- `02-svg`: primary, icon and micro versions, each light/dark/black/white. Self-contained SVG path artwork.
- `03-png`: transparent full-size primary and icon PNG renders.
- `04-app-icons`: transparent square PNGs (16–1024 px), light and dark; multi-size favicon ICO.
- `05-github`: square avatar, 1280×640 social preview, README example.
- `06-guidelines`: brand board, small-size visual check, this guide and JSON tokens.

## Release gates
1. User approval of vector reconstruction vs original reference.
2. Test icon rendering on actual KDE/GNOME launcher, GitHub light/dark themes and application packaging.
3. Search GitHub, npm, relevant package registries, domains and official trademark databases; evaluate similar names and logo similarity. No clearance is implied by this kit.
4. Review the existing project's release and package identifiers before renaming, preserve upgrade paths and avoid implying endorsement by Linux/Tux owners.
5. Approve final assets and record the selected version in GitHub Project Lab. The kit is imported under `docs/branding/` and `src-gui/brand/`; release approval and trademark/package clearance remain pending.
