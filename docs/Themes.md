# Themes

Themes change Avi’s local visual appearance only.

## Choose a color scheme

Open **Settings → Personalization → Theme** and select a **Color mode**:

- **System** — the default; follows the operating-system preference in real time;
- **Light** — keeps Avi in light mode;
- **Dark** — keeps Avi in dark mode.

Enable **Transparent sidebar** in the same section to use the active theme’s transparent surfaces over the operating system’s native window effect. Avi uses Tabbed Mica on Windows 11, requests Acrylic on Windows 10, uses native Sidebar vibrancy on macOS, and keeps the standard opaque sidebar on Linux. Windows 700 px wide or narrower always use opaque surfaces, because the Sidebar opens as a drawer over the chat. Electron only officially supports its Windows background-material API on Windows 11 22H2 and later, so Acrylic availability on Windows 10 depends on the operating system and Electron runtime.

## Choose a theme

Choose a theme card in the **Theme** tab. Available themes are:

- **Axion** — default; neutral surfaces with a vivid green accent;
- **Monokai** — charcoal surfaces with neon colors;
- **Absolute** — warm paper and clay tones;
- **Code** — based on the VS Code 2026 Light and Dark themes, with the chat, auxiliary panel, and settings content shown as rounded surfaces inset in the window chrome, and VS Code-style menus, composer, and code blocks;
- **Goblin** — technical blue on crisp neutral surfaces;
- **GitHub** — GitHub Light Default and GitHub Dark Default, using GitHub's Primer colors;
- **Catppuccin** — Catppuccin Latte in light mode and Catppuccin Mocha in dark mode, with the Mauve accent;
- **Solarized** — Solarized Light and Solarized Dark, using Ethan Schoonover's 16-color palette; hover and border surfaces are blends of official base tones;
- **Nord** — Nord's Snow Storm surfaces in light mode and Polar Night in dark mode, with Frost accents; in light mode, Aurora status and syntax colors are darkened toward `nord0` to stay readable on Snow Storm;
- **Tokyo Night** — Tokyo Night Light and Tokyo Night from the official VS Code theme;
- **Darcula** — JetBrains Darcula in dark mode and IntelliJ Light in light mode.

Theme and mode changes are applied immediately and stored in renderer `localStorage` under `aivax.appearance`. Invalid saved values fall back to Axion and System.

## Create a theme

Open **Settings → Personalization → Theme → Create theme**. Name the theme, choose an interface font and accent color, and use **Contrast** to adjust the separation between text, borders, and surfaces. Switch the preview between **Light** and **Dark** without changing Avi’s current color mode. Avi adjusts the accent for readability in each mode.

**Save and apply** installs and selects the theme without restarting. It also appears under **Settings → Plugins**, where you can disable or remove it like other local plugins.

## Preview and behavior

Theme cards preview the Sidebar, messages, code, and composer. When **Color mode** is **System**, the cards follow the current system scheme.

To customize the image behind the main chat, open **Settings → Personalization → Background**. Use **Select image**, **Change image**, or **Remove** above the preview. Adjust the image’s blend mode, opacity, and layout in the live preview:

- **Image fit:** **Cover** fills the chat area and may crop the image; **Fit** shows the whole image without cropping; **None** repeats the image at its original size as a pattern.
- **Image position:** **Centered**, **Right**, or **Left** sets the horizontal alignment. The image stays vertically centered.

Changes apply immediately. Avi stores its own managed copy of the image and remembers the layout. Existing backgrounds default to **Cover** and **Centered**.

The Absolute theme disables the animated empty-chat background. Other themes may display it when WebGPU is available. Missing animation does not affect conversation behavior.

Each theme defines `--background-transparent-0` through `--background-transparent-5`, translucent counterparts of its normal background surfaces. The Sidebar uses these surfaces while **Transparent sidebar** is enabled.

Buttons, dropdowns, toggles, and fields outside the chat derive from the theme's surfaces and accent. A theme can retune all of them at once with the control tokens: `--control-background`, `--control-background-hover`, `--control-text`, `--control-primary-background`, `--control-primary-text`, `--control-accent`, `--control-focus-ring`, `--control-radius`, and `--control-radius-multiline`. The Code theme uses them to give every control its 6 px corners.

Themes do not change personality, instructions, model selection, permissions, or conversation content. See [Personalities](Personalities.md).
