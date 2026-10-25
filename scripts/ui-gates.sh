#!/usr/bin/env bash
# UI refactor gate counts (docs/UI_REFACTOR_TODO.md §G). Run from repo root. Numbers must only go down.
cd "$(dirname "$0")/../src" || exit 1
c() { rg -c "$1" features app shared/ui --glob '*.tsx' --glob '!*.test.*' 2>/dev/null | awk -F: '{s+=$2} END{print s+0}'; }
printf '%-16s %s\n' raw_button        "$(c '<button')"
printf '%-16s %s\n' raw_form_field    "$(c '<input|<select|<textarea')"
printf '%-16s %s\n' fixed_inset_modal "$(c 'fixed inset-0')"
printf '%-16s %s\n' tw_palette_color  "$(c '(bg|text|border|ring|from|to|fill|stroke)-(red|rose|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|slate|gray|zinc|neutral|stone)-[0-9]')"
printf '%-16s %s\n' hex_literal       "$(c '#[0-9a-fA-F]{6}\b|#[0-9a-fA-F]{3}\b')"
printf '%-16s %s\n' tiny_text         "$(c 'text-\[(9|10)px\]')"
printf '%-16s %s\n' z_ad_hoc          "$(c 'z-(50|\[[0-9]+\])')"
printf '%-16s %s\n' hover_border      "$(c 'hover:border')"
printf '%-16s %s\n' uppercase_label   "$(c 'uppercase tracking')"
printf '%-16s %s\n' browser_dialog    "$(c '\b(alert|confirm|prompt)\(')"
printf '%-16s %s\n' legacy_ui_import  "$(c "shared/ui/(Button|IconButton|Input|Select|Textarea|Tabs|Spinner|Kbd|EmptyState|Toast|DbErrorBanner)\"")"
printf '%-16s %s\n' ds_import         "$(c 'shared/ds')"
