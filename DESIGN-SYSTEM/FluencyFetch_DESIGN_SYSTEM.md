# FluencyFetch Website Design System

Use this document as the visual and implementation source of truth when building or updating the FluencyFetch website.

## 1. Product and visual direction

**Brand:** FluencyFetch  
**Brand promise:** Learn English naturally. Speak confidently.  
**Visual direction:** Modern learning technology, energetic but trustworthy, with a dark navy foundation and electric-blue highlights.

The visual identity is inspired by the FluencyFetch artwork: deep navy/near-black backgrounds, vivid blue and cyan light, strong contrast, clean geometric surfaces, and confident typography.

### Design principles
1. **Trust first:** Use navy and restrained blue accents. Avoid making every component glow.
2. **Clear hierarchy:** Large, direct headings; short supporting copy; obvious primary actions.
3. **Energy with restraint:** Reserve gradients and glow for hero areas, primary actions, active states, and selected media.
4. **Readable by default:** Maintain strong text contrast and comfortable line lengths.
5. **Consistent components:** Reuse tokens and shared components rather than inventing one-off colors or radii.

## 2. Color tokens

### Brand

| Token | Hex | Intended use |
|---|---|---|
| `--ffcom-primary` | `#086BFF` | Primary buttons, links, active controls |
| `--ffcom-primary-hover` | `#0645C8` | Hover/pressed emphasis |
| `--ffcom-deep-blue` | `#0052CC` | Secondary blue emphasis |
| `--ffcom-cyan` | `#00D4FF` | Highlights, focus accents, small visual details |
| `--ffcom-midnight` | `#030817` | Main dark background |
| `--ffcom-navy` | `#0A1F44` | Deep branded surface |
| `--ffcom-white` | `#F8FAFC` | Main light text |

### UI surfaces and text

| Token | Hex | Intended use |
|---|---|---|
| `--ffcom-bg` | `#030817` | Main page background |
| `--ffcom-bg-secondary` | `#0A1530` | Secondary sections |
| `--ffcom-surface` | `#0D1B3A` | Cards and panels |
| `--ffcom-surface-raised` | `#102653` | Elevated cards, menus |
| `--ffcom-border` | `#19376B` | Subtle borders and dividers |
| `--ffcom-text` | `#F4F7FF` | Primary text |
| `--ffcom-text-muted` | `#A8B6D3` | Secondary text |
| `--ffcom-text-subtle` | `#7F91B3` | Captions and metadata |
| `--ffcom-disabled` | `#64748B` | Disabled controls |

### Semantic colors

| Token | Hex |
|---|---|
| `--ffcom-success` | `#22C55E` |
| `--ffcom-warning` | `#F59E0B` |
| `--ffcom-error` | `#EF4444` |
| `--ffcom-info` | `#00BFFF` |

Use semantic colors only for their meanings. Do not replace the brand blue with green or orange for ordinary emphasis.

## 3. Gradients and effects

```css
--ffcom-gradient-hero: linear-gradient(120deg, #030817 0%, #0645C8 55%, #00A6FF 100%);
--ffcom-gradient-primary: linear-gradient(90deg, #086BFF 0%, #00A6FF 100%);
--ffcom-gradient-dark: linear-gradient(120deg, #102653 0%, #030817 100%);
--ffcom-shadow-blue: 0 0 24px rgba(8, 107, 255, 0.25);
--ffcom-shadow-blue-strong: 0 0 36px rgba(0, 166, 255, 0.30);
```

**Usage rules**
- Use the hero gradient for a small number of high-impact sections, not every section.
- Use the primary gradient on primary calls to action where it improves emphasis.
- Prefer a subtle border over a glow for ordinary cards.
- Avoid strong glow behind paragraphs or small text.
- Keep body text on solid surfaces for readability.

## 4. Typography

**Preferred font:** Inter. Use a system sans-serif fallback if Inter is unavailable.

```css
font-family: Inter, ui-sans-serif, system-ui, -apple-system,
  BlinkMacSystemFont, "Segoe UI", sans-serif;
```

| Style | Desktop size | Weight | Line height |
|---|---:|---:|---:|
| H1 | 48–64px | 750–800 | 1.05–1.15 |
| H2 | 32–40px | 700–750 | 1.15–1.25 |
| H3 | 24px | 650–700 | 1.25–1.35 |
| H4 | 20px | 600–650 | 1.3 |
| Body | 16px | 400 | 1.5–1.7 |
| Small | 14px | 400–500 | 1.45–1.6 |
| Button | 15–16px | 600 | 1.2 |

Use responsive typography with `clamp()` for large headings. Keep headings concise and conversational. Avoid overly condensed or decorative fonts.

## 5. Layout, spacing, and shape

Use a consistent 4px spacing base.

```css
--ffcom-space-1: 4px;
--ffcom-space-2: 8px;
--ffcom-space-3: 12px;
--ffcom-space-4: 16px;
--ffcom-space-5: 20px;
--ffcom-space-6: 24px;
--ffcom-space-8: 32px;
--ffcom-space-10: 40px;
--ffcom-space-12: 48px;
--ffcom-space-16: 64px;
--ffcom-space-20: 80px;
```

Recommended shape tokens:

```css
--ffcom-radius-sm: 8px;
--ffcom-radius-md: 12px;
--ffcom-radius-lg: 16px;
--ffcom-radius-xl: 24px;
--ffcom-radius-pill: 999px;
```

Recommended layout:
- Main content max width: `1200px` to `1280px`.
- Reading content max width: `680px` to `760px`.
- Desktop page gutters: `32px` to `48px`.
- Mobile page gutters: `16px` to `20px`.
- Use generous vertical spacing between major sections.
- Cards should align to a consistent grid.

## 6. Component guidance

### Primary button
- Background: `--ffcom-gradient-primary` or `--ffcom-primary`.
- Text: white.
- Font weight: 600.
- Radius: `--ffcom-radius-md`.
- Minimum height: 44px.
- Hover: slightly darker/brighter blue and subtle elevation.
- Focus: visible cyan/blue outline with sufficient offset.
- Disabled: muted background and text; do not rely on opacity alone.

### Secondary button
- Transparent or navy surface.
- Border: `1px solid var(--ffcom-primary)`.
- Text: `--ffcom-text`.
- Hover: subtle blue-tinted surface.

### Cards
- Background: `--ffcom-surface`.
- Border: `1px solid var(--ffcom-border)`.
- Radius: `--ffcom-radius-lg`.
- Use a subtle shadow only when elevation is needed.
- Keep card content uncluttered.

### Inputs
- Background: `--ffcom-bg-secondary`.
- Text: `--ffcom-text`.
- Placeholder: `--ffcom-text-subtle`.
- Border: `1px solid var(--ffcom-border)`.
- Focus: primary-blue border plus a visible focus ring.
- Error messages should use `--ffcom-error` and explain how to fix the issue.

### Links
- Default: `--ffcom-cyan` or `--ffcom-primary` depending on background.
- Underline on hover or keep a clear visual affordance.
- Never communicate link state by color alone.

### Navigation
- Keep the navigation simple and high contrast.
- Use a restrained navy surface.
- Highlight the active item with primary blue or a small cyan indicator.
- Make mobile navigation touch targets at least 44px high.

### Video and lesson surfaces
- Use dark navy surfaces to let video content stand out.
- Use cyan/blue for active transcript phrases, playback controls, and selected states.
- Keep captions and transcript text readable; do not put bright glow behind text.
- Loading states should use a message/illustration separately from the actual programmatic progress indicator.

## 7. Dark and light mode

The default brand presentation is dark-first. If a light theme is implemented, preserve the same blue brand accents and use a neutral, cool-tinted background.

Suggested light-mode tokens:

```css
[data-theme="light"] {
  --ffcom-bg: #F4F7FF;
  --ffcom-bg-secondary: #EAF0FC;
  --ffcom-surface: #FFFFFF;
  --ffcom-surface-raised: #FFFFFF;
  --ffcom-border: #D7E1F2;
  --ffcom-text: #101A30;
  --ffcom-text-muted: #52627F;
  --ffcom-text-subtle: #71809B;
}
```

Do not assume every page must be dark. Choose the theme based on the existing product and user preference, but keep the tokens consistent.

## 8. Accessibility requirements

- Target WCAG 2.2 AA contrast for text and interactive controls.
- Do not use cyan or blue text on a similarly bright blue background.
- Do not rely on color alone for success, error, selected, or disabled states.
- Provide visible keyboard focus indicators.
- Respect `prefers-reduced-motion`.
- Keep interactive targets at least 44×44 CSS pixels where practical.
- Ensure gradients do not reduce text contrast.
- Test colors in their actual combinations, not just as isolated swatches.

## 9. CSS starter tokens

Use this as the initial global token layer. Adapt naming to the project's existing conventions instead of creating duplicate token systems.

```css
:root {
  color-scheme: dark;

  --ffcom-primary: #086BFF;
  --ffcom-primary-hover: #0645C8;
  --ffcom-deep-blue: #0052CC;
  --ffcom-cyan: #00D4FF;
  --ffcom-midnight: #030817;
  --ffcom-navy: #0A1F44;
  --ffcom-white: #F8FAFC;

  --ffcom-bg: #030817;
  --ffcom-bg-secondary: #0A1530;
  --ffcom-surface: #0D1B3A;
  --ffcom-surface-raised: #102653;
  --ffcom-border: #19376B;

  --ffcom-text: #F4F7FF;
  --ffcom-text-muted: #A8B6D3;
  --ffcom-text-subtle: #7F91B3;
  --ffcom-disabled: #64748B;

  --ffcom-success: #22C55E;
  --ffcom-warning: #F59E0B;
  --ffcom-error: #EF4444;
  --ffcom-info: #00BFFF;

  --ffcom-gradient-hero: linear-gradient(120deg, #030817 0%, #0645C8 55%, #00A6FF 100%);
  --ffcom-gradient-primary: linear-gradient(90deg, #086BFF 0%, #00A6FF 100%);
  --ffcom-gradient-dark: linear-gradient(120deg, #102653 0%, #030817 100%);

  --ffcom-shadow-blue: 0 0 24px rgba(8, 107, 255, 0.25);

  --ffcom-radius-sm: 8px;
  --ffcom-radius-md: 12px;
  --ffcom-radius-lg: 16px;
  --ffcom-radius-xl: 24px;
  --ffcom-radius-pill: 999px;

  --ffcom-font: Inter, ui-sans-serif, system-ui, -apple-system,
    BlinkMacSystemFont, "Segoe UI", sans-serif;
}
```

## 10. Instructions for Claude Code

When implementing this design system:

1. First inspect the existing project structure, framework, styling approach, and current component library.
2. Do not rewrite the app architecture or replace existing dependencies without a clear reason.
3. Map these design tokens into the project's existing CSS variables, Tailwind theme, or styling system.
4. Reuse existing components where possible; update their styles consistently.
5. Prioritize shared primitives: buttons, inputs, cards, navigation, badges, dialogs, and lesson/video surfaces.
6. Preserve existing functionality, routes, responsive behavior, and accessibility.
7. Do not apply gradients and glow effects indiscriminately. Use them sparingly as described above.
8. Check mobile, tablet, and desktop layouts.
9. Verify text contrast, keyboard focus, hover, active, disabled, loading, success, and error states.
10. At the end, summarize the files changed and any design decisions or gaps.

**Important:** Treat this document as the visual source of truth, but inspect the codebase before making changes. If existing project conventions conflict with this document, adapt the tokens to the project rather than introducing a parallel styling architecture.
