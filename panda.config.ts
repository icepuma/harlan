import { defineConfig } from "@pandacss/dev";

export default defineConfig({
  preflight: true,
  presets: ["@pandacss/preset-base", "@pandacss/preset-panda"],
  include: ["./src/**/*.{vue,ts,tsx,js,jsx}"],
  exclude: [],
  outdir: "styled-system",
  theme: {
    extend: {
      tokens: {
        fonts: {
          sans: {
            value:
              '"Geist Variable", ui-sans-serif, system-ui, -apple-system, sans-serif',
          },
          mono: {
            value:
              '"Geist Mono Variable", ui-monospace, SFMono-Regular, Menlo, monospace',
          },
        },
        colors: {
          abyss: {
            950: { value: "#070b10" },
            900: { value: "#0b1219" },
            850: { value: "#101a24" },
            800: { value: "#152230" },
            700: { value: "#1c2f41" },
            600: { value: "#29455c" },
            500: { value: "#3a627d" },
            400: { value: "#6f93a8" },
            300: { value: "#a9c3d2" },
          },
          ice: {
            50: { value: "#eef3f6" },
            100: { value: "#dbe5ec" },
            200: { value: "#b8c9d4" },
            300: { value: "#a8b8c4" },
            400: { value: "#8fa6b5" },
          },
          horizon: {
            300: { value: "#8ceaf5" },
            400: { value: "#52d6e6" },
            500: { value: "#2bbbd0" },
            600: { value: "#1b8fa3" },
          },
          amber: {
            300: { value: "#f6c98a" },
            400: { value: "#eeaa5a" },
            500: { value: "#d98a36" },
            600: { value: "#a96423" },
          },
          signal: {
            red: { value: "#ff8b7c" },
            green: { value: "#86e0b4" },
            blue: { value: "#8cc8ff" },
          },
        },
      },
      semanticTokens: {
        colors: {
          surface: {
            canvas: {
              value: { base: "#eef4f8", _dark: "{colors.abyss.950}" },
            },
            panel: {
              value: { base: "#ffffff", _dark: "{colors.abyss.900}" },
            },
            raised: {
              value: { base: "#e6eff5", _dark: "{colors.abyss.850}" },
            },
            active: {
              value: { base: "#d7e9f2", _dark: "{colors.abyss.800}" },
            },
          },
          ink: {
            strong: {
              value: { base: "#0b1a24", _dark: "{colors.ice.50}" },
            },
            primary: {
              value: { base: "#172c3a", _dark: "{colors.ice.100}" },
            },
            secondary: {
              value: { base: "#2b4252", _dark: "{colors.ice.200}" },
            },
            tertiary: {
              value: { base: "#40596a", _dark: "{colors.ice.300}" },
            },
            muted: {
              value: { base: "#526a7a", _dark: "{colors.ice.400}" },
            },
          },
          line: {
            subtle: {
              value: {
                base: "rgba(15, 42, 60, 0.08)",
                _dark: "rgba(190, 220, 235, 0.08)",
              },
            },
            base: {
              value: {
                base: "rgba(15, 42, 60, 0.11)",
                _dark: "rgba(190, 220, 235, 0.10)",
              },
            },
            medium: {
              value: {
                base: "rgba(15, 42, 60, 0.14)",
                _dark: "rgba(190, 220, 235, 0.12)",
              },
            },
            strong: {
              value: {
                base: "rgba(15, 42, 60, 0.19)",
                _dark: "rgba(190, 220, 235, 0.14)",
              },
            },
            hover: {
              value: {
                base: "rgba(15, 42, 60, 0.32)",
                _dark: "rgba(190, 220, 235, 0.24)",
              },
            },
          },
          accent: {
            solid: {
              value: { base: "#22b3c7", _dark: "{colors.horizon.400}" },
            },
            hover: {
              value: { base: "#199cb0", _dark: "{colors.horizon.300}" },
            },
            ink: {
              value: { base: "#03151a", _dark: "#070b10" },
            },
            fg: {
              value: { base: "#0a6e80", _dark: "{colors.horizon.300}" },
            },
            ring: {
              value: { base: "#0a7f92", _dark: "{colors.horizon.400}" },
            },
            line: {
              value: {
                base: "rgba(10, 110, 128, 0.30)",
                _dark: "rgba(82, 214, 230, 0.28)",
              },
            },
            lineStrong: {
              value: {
                base: "rgba(10, 110, 128, 0.45)",
                _dark: "rgba(82, 214, 230, 0.4)",
              },
            },
          },
          lab: {
            fg: {
              value: { base: "#8a5214", _dark: "{colors.amber.300}" },
            },
            solid: {
              value: { base: "#c9781f", _dark: "{colors.amber.400}" },
            },
            line: {
              value: {
                base: "rgba(160, 90, 20, 0.36)",
                _dark: "rgba(238, 170, 90, 0.32)",
              },
            },
            tint: {
              value: {
                base: "rgba(201, 120, 31, 0.10)",
                _dark: "rgba(238, 170, 90, 0.08)",
              },
            },
          },
          ok: {
            fg: {
              value: { base: "#0f7a4a", _dark: "{colors.signal.green}" },
            },
            tint: {
              value: {
                base: "rgba(15, 122, 74, 0.08)",
                _dark: "rgba(134, 224, 180, 0.08)",
              },
            },
            line: {
              value: {
                base: "rgba(15, 122, 74, 0.30)",
                _dark: "rgba(134, 224, 180, 0.30)",
              },
            },
          },
          danger: {
            fg: {
              value: { base: "#b3261e", _dark: "{colors.signal.red}" },
            },
            tint: {
              value: {
                base: "rgba(179, 38, 30, 0.07)",
                _dark: "rgba(255, 139, 124, 0.08)",
              },
            },
            tintHover: {
              value: {
                base: "rgba(179, 38, 30, 0.11)",
                _dark: "rgba(255, 139, 124, 0.10)",
              },
            },
            line: {
              value: {
                base: "rgba(179, 38, 30, 0.32)",
                _dark: "rgba(255, 139, 124, 0.35)",
              },
            },
          },
          info: {
            fg: {
              value: { base: "#1d5f9e", _dark: "{colors.signal.blue}" },
            },
          },
          overlay: {
            backdrop: {
              value: {
                base: "rgba(10, 28, 40, 0.38)",
                _dark: "rgba(4, 9, 7, 0.62)",
              },
            },
            modal: {
              value: {
                base: "rgba(10, 28, 40, 0.46)",
                _dark: "rgba(4, 9, 7, 0.72)",
              },
            },
          },
        },
        shadows: {
          mark: {
            value: {
              base: "0 6px 16px rgba(15, 45, 64, 0.16)",
              _dark: "0 6px 16px rgba(0, 0, 0, 0.28)",
            },
          },
          drawer: {
            value: {
              base: "16px 0 48px rgba(15, 45, 64, 0.18)",
              _dark: "16px 0 48px rgba(0, 0, 0, 0.45)",
            },
          },
          focus: {
            value: {
              base: "0 10px 28px rgba(15, 45, 64, 0.12)",
              _dark: "0 10px 28px rgba(0, 0, 0, 0.28)",
            },
          },
          lift: {
            value: {
              base: "0 12px 28px rgba(15, 45, 64, 0.18)",
              _dark: "0 12px 28px rgba(0, 0, 0, 0.32)",
            },
          },
          button: {
            value: {
              base: "0 8px 20px rgba(15, 45, 64, 0.15)",
              _dark: "0 8px 20px rgba(0, 0, 0, 0.26)",
            },
          },
          modal: {
            value: {
              base: "0 24px 60px rgba(15, 45, 64, 0.22)",
              _dark: "0 24px 60px rgba(0, 0, 0, 0.5)",
            },
          },
          tab: {
            value: {
              base: "0 1px 2px rgba(15, 45, 64, 0.10)",
              _dark: "0 1px 0 rgba(255, 255, 255, 0.04)",
            },
          },
        },
      },
    },
  },
  globalCss: {
    "html, body, #app": { height: "100%" },
    body: {
      margin: 0,
      bg: "surface.canvas",
      color: "ink.strong",
      fontFamily: "sans",
      fontSize: "14px",
      lineHeight: "1.55",
      WebkitFontSmoothing: "antialiased",
      textRendering: "optimizeLegibility",
    },
    "::selection": {
      bg: "accent.solid",
      color: "accent.ink",
    },
    "*": {
      boxSizing: "border-box",
      scrollbarWidth: "thin",
      scrollbarColor: "token(colors.line.strong) transparent",
    },
    "::-webkit-scrollbar": { width: "10px", height: "10px" },
    "::-webkit-scrollbar-track": { background: "transparent" },
    "::-webkit-scrollbar-thumb": {
      background: "token(colors.line.strong)",
      borderRadius: "999px",
      border: "3px solid transparent",
      backgroundClip: "content-box",
    },
    "::-webkit-scrollbar-thumb:hover": {
      background: "token(colors.line.hover)",
      border: "3px solid transparent",
      backgroundClip: "content-box",
    },
    "button, input, textarea, select": {
      fontFamily: "inherit",
    },
    ":focus-visible": {
      outline: "2px solid token(colors.accent.ring)",
      outlineOffset: "2px",
    },
    "input::placeholder, textarea::placeholder": {
      color: "token(colors.ink.muted)",
      opacity: 1,
    },
    "input, textarea": { caretColor: "token(colors.accent.ring)" },
  },
});
