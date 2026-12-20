<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useId } from "vue";
import { css } from "../../styled-system/css";
import Icon from "./Icon.vue";
import type { Account } from "./api";

const props = withDefaults(
  defineProps<{
    accounts: Account[];
    selectedAccountId: string | null;
    variant?: "sidebar" | "overview";
    lockOtherAccounts?: boolean;
  }>(),
  { variant: "sidebar", lockOtherAccounts: false },
);

const emit = defineEmits<{
  (e: "start", accountId: string): void;
}>();

const rootEl = ref<HTMLElement | null>(null);
const triggerEl = ref<HTMLButtonElement | null>(null);
const menuEl = ref<HTMLElement | null>(null);
const open = ref(false);
const menuId = `new-chat-menu-${useId()}`;

const MENU_GAP = 8;
const VIEWPORT_PAD = 12;
const MENU_MAX_WIDTH = 260;
const MENU_MAX_HEIGHT = 320;

const menuPos = ref({
  left: VIEWPORT_PAD,
  top: VIEWPORT_PAD,
  width: MENU_MAX_WIDTH,
  maxHeight: MENU_MAX_HEIGHT,
});

const menuStyle = computed(() => ({
  left: `${menuPos.value.left}px`,
  top: `${menuPos.value.top}px`,
  width: `${menuPos.value.width}px`,
  maxHeight: `${menuPos.value.maxHeight}px`,
}));

const selectedAccount = computed(
  () =>
    props.accounts.find((account) => account.id === props.selectedAccountId) ??
    null,
);

function positionMenu(measured: boolean) {
  const anchor = rootEl.value ?? triggerEl.value;
  if (!anchor) return;
  const rect = anchor.getBoundingClientRect();
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const width = Math.min(
    MENU_MAX_WIDTH,
    Math.max(200, vw - VIEWPORT_PAD * 2),
  );
  const maxHeight = Math.max(
    160,
    Math.min(MENU_MAX_HEIGHT, vh - VIEWPORT_PAD * 2),
  );
  const estimatedHeight = Math.min(
    48 + props.accounts.length * 46,
    maxHeight,
  );
  let height = estimatedHeight;
  if (measured && menuEl.value) {
    const menu = menuEl.value;
    height =
      menu.scrollHeight + (menu.offsetHeight - menu.clientHeight);
  }

  let left =
    props.variant === "sidebar" ? rect.right - width : rect.left;
  left = Math.min(
    Math.max(left, VIEWPORT_PAD),
    Math.max(VIEWPORT_PAD, vw - VIEWPORT_PAD - width),
  );

  const below = rect.bottom + MENU_GAP;
  const spaceBelow = vh - VIEWPORT_PAD - below;
  const spaceAbove = rect.top - MENU_GAP - VIEWPORT_PAD;
  let top = below;
  let heightCap = maxHeight;

  if (height <= spaceBelow) {
    top = below;
  } else if (height <= spaceAbove) {
    top = rect.top - MENU_GAP - height;
  } else if (spaceAbove >= spaceBelow) {
    heightCap = Math.max(80, Math.min(maxHeight, spaceAbove));
    const capped = Math.min(height, heightCap);
    top = Math.max(VIEWPORT_PAD, rect.top - MENU_GAP - capped);
  } else {
    heightCap = Math.max(80, Math.min(maxHeight, spaceBelow));
    top = below;
  }

  menuPos.value = { left, top, width, maxHeight: heightCap };
}

function menuItems(): HTMLButtonElement[] {
  if (!menuEl.value) return [];
  return [...menuEl.value.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')].filter(
    (item) => !item.disabled,
  );
}

async function openMenu(focus: "selected" | "first" = "selected") {
  positionMenu(false);
  open.value = true;
  await nextTick();
  positionMenu(true);
  const items = menuItems();
  if (items.length === 0) return;
  if (focus === "selected") {
    const current = items.find(
      (item) => item.getAttribute("aria-checked") === "true",
    );
    (current ?? items[0])?.focus();
  } else {
    items[0]?.focus();
  }
}

function closeMenu(returnFocus = false) {
  if (!open.value) return;
  open.value = false;
  if (returnFocus) triggerEl.value?.focus();
}

function toggleMenu() {
  if (open.value) closeMenu(true);
  else void openMenu();
}

function startSelected() {
  if (!props.selectedAccountId) {
    void openMenu();
    return;
  }
  closeMenu();
  emit("start", props.selectedAccountId);
}

function choose(accountId: string) {
  closeMenu();
  emit("start", accountId);
}

function isLocked(account: Account): boolean {
  return props.lockOtherAccounts && account.id !== props.selectedAccountId;
}

function onTriggerKeydown(event: KeyboardEvent) {
  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    event.preventDefault();
    void openMenu("selected");
  } else if (event.key === "Escape" && open.value) {
    event.preventDefault();
    event.stopPropagation();
    closeMenu(true);
  }
}

function onMenuKeydown(event: KeyboardEvent) {
  if (event.key === "Escape") {
    event.preventDefault();
    event.stopPropagation();
    closeMenu(true);
    return;
  }
  if (event.key === "Tab") {
    closeMenu();
    return;
  }
  const items = menuItems();
  if (items.length === 0) return;
  const index = items.indexOf(document.activeElement as HTMLButtonElement);
  if (event.key === "ArrowDown") {
    event.preventDefault();
    items[(index + 1) % items.length]?.focus();
  } else if (event.key === "ArrowUp") {
    event.preventDefault();
    items[(index - 1 + items.length) % items.length]?.focus();
  } else if (event.key === "Home") {
    event.preventDefault();
    items[0]?.focus();
  } else if (event.key === "End") {
    event.preventDefault();
    items[items.length - 1]?.focus();
  }
}

function onDocPointerDown(event: PointerEvent) {
  if (!open.value) return;
  const target = event.target as Node | null;
  if (
    target &&
    (rootEl.value?.contains(target) || menuEl.value?.contains(target))
  ) {
    return;
  }
  closeMenu();
}

function onDocScroll(event: Event) {
  if (!open.value) return;
  const target = event.target as Node | null;
  if (target && menuEl.value?.contains(target)) return;
  closeMenu();
}

function onWindowResize() {
  if (open.value) positionMenu(true);
}

onMounted(() => {
  document.addEventListener("pointerdown", onDocPointerDown, true);
  document.addEventListener("scroll", onDocScroll, true);
  window.addEventListener("resize", onWindowResize);
});

onBeforeUnmount(() => {
  document.removeEventListener("pointerdown", onDocPointerDown, true);
  document.removeEventListener("scroll", onDocScroll, true);
  window.removeEventListener("resize", onWindowResize);
});

const s = {
  wrap: css({
    position: "relative",
    display: "inline-flex",
  }),
  group: css({
    display: "inline-flex",
    alignItems: "stretch",
    borderRadius: "8px",
    transition: "background 0.15s, border-color 0.15s, transform 0.12s",
  }),
  sidebarGroup: css({
    border: "1px solid token(colors.line.base)",
    bg: "surface.raised",
    _hover: { borderColor: "accent.lineStrong" },
  }),
  overviewGroup: css({
    width: "fit-content",
    maxWidth: "100%",
    bg: "accent.solid",
    boxShadow: "button",
    _hover: { bg: "accent.hover" },
    _active: { transform: "translateY(1px)" },
  }),
  sidebarMain: css({
    display: "inline-flex",
    alignItems: "center",
    gap: "6px",
    px: "8px",
    py: "4px",
    minHeight: { base: "44px", md: "auto" },
    border: "none",
    borderRadius: "8px 0 0 8px",
    bg: "transparent",
    color: "ink.primary",
    fontSize: "12px",
    fontWeight: "500",
    cursor: "pointer",
    transition: "color 0.15s, background 0.15s",
    _hover: { color: "accent.fg", bg: "surface.active" },
    _disabled: { opacity: 0.5, cursor: "not-allowed" },
  }),
  sidebarChevron: css({
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    px: "6px",
    minWidth: { base: "44px", md: "26px" },
    minHeight: { base: "44px", md: "auto" },
    border: "none",
    borderLeft: "1px solid token(colors.line.subtle)",
    borderRadius: "0 8px 8px 0",
    bg: "transparent",
    color: "ink.muted",
    cursor: "pointer",
    transition: "color 0.15s, background 0.15s",
    _hover: { color: "accent.fg", bg: "surface.active" },
  }),
  overviewMain: css({
    display: "inline-flex",
    alignItems: "center",
    gap: "8px",
    minWidth: 0,
    px: "16px",
    py: "8px",
    minHeight: { base: "44px", md: "auto" },
    border: "none",
    borderRadius: "8px 0 0 8px",
    bg: "transparent",
    color: "accent.ink",
    fontSize: "13px",
    fontWeight: "600",
    cursor: "pointer",
    _disabled: { opacity: 0.5, cursor: "not-allowed" },
  }),
  overviewChevron: css({
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    px: "8px",
    minWidth: { base: "44px", md: "30px" },
    minHeight: { base: "44px", md: "auto" },
    border: "none",
    borderLeft: "1px solid token(colors.accent.ink)",
    borderRadius: "0 8px 8px 0",
    bg: "transparent",
    color: "accent.ink",
    cursor: "pointer",
    opacity: 0.82,
    transition: "opacity 0.15s",
    _hover: { opacity: 1 },
  }),
  label: css({ whiteSpace: "nowrap", flexShrink: 0 }),
  accountHint: css({
    minWidth: 0,
    maxWidth: "140px",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    fontFamily: "mono",
    fontSize: "11px",
    fontWeight: "500",
    letterSpacing: "0.04em",
    opacity: 0.72,
  }),
  chevronIcon: css({ transition: "transform 0.15s ease" }),
  chevronIconOpen: css({ transform: "rotate(180deg)" }),
  menu: css({
    position: "fixed",
    zIndex: 80,
    boxSizing: "border-box",
    overflowY: "auto",
    overscrollBehavior: "contain",
    p: "8px",
    border: "1px solid token(colors.line.medium)",
    borderRadius: "12px",
    bg: "surface.panel",
    boxShadow: "lift",
    display: "flex",
    flexDirection: "column",
    gap: "2px",
    animation: "harlan-rise 0.14s ease-out",
  }),
  menuLabel: css({
    px: "10px",
    pt: "4px",
    pb: "8px",
    fontFamily: "mono",
    fontSize: "11px",
    fontWeight: "600",
    lineHeight: "1.2",
    letterSpacing: "0.14em",
    textTransform: "uppercase",
    color: "ink.muted",
  }),
  menuItem: css({
    display: "flex",
    alignItems: "center",
    gap: "10px",
    width: "100%",
    px: "10px",
    py: "6px",
    minHeight: { base: "44px", md: "auto" },
    border: "1px solid transparent",
    borderRadius: "8px",
    bg: "transparent",
    color: "ink.primary",
    textAlign: "left",
    cursor: "pointer",
    transition: "background 0.15s, border-color 0.15s, color 0.15s",
    _hover: { bg: "surface.raised", color: "ink.strong" },
    _focusVisible: {
      outline: "2px solid token(colors.accent.ring)",
      outlineOffset: "-2px",
    },
    _disabled: {
      opacity: 0.45,
      cursor: "not-allowed",
      _hover: { bg: "transparent", color: "ink.primary" },
    },
  }),
  menuItemActive: css({
    bg: "surface.active",
    borderColor: "accent.line",
    color: "ink.strong",
  }),
  menuIcon: css({
    width: "30px",
    height: "30px",
    borderRadius: "8px",
    display: "grid",
    placeItems: "center",
    flexShrink: 0,
    bg: "surface.canvas",
    border: "1px solid token(colors.line.subtle)",
    color: "accent.fg",
  }),
  menuText: css({
    flex: 1,
    minWidth: 0,
    display: "flex",
    flexDirection: "column",
    gap: "2px",
  }),
  menuName: css({
    fontSize: "13px",
    fontWeight: "500",
    lineHeight: "1.25",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  }),
  menuMeta: css({
    fontFamily: "mono",
    fontSize: "11px",
    lineHeight: "1.25",
    letterSpacing: "0.06em",
    color: "ink.muted",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  }),
  menuCheck: css({ color: "accent.fg", flexShrink: 0 }),
};
</script>

<template>
  <div ref="rootEl" :class="s.wrap">
    <div
      :class="[
        s.group,
        variant === 'overview' ? s.overviewGroup : s.sidebarGroup,
      ]"
    >
      <button
        type="button"
        :class="variant === 'overview' ? s.overviewMain : s.sidebarMain"
        :disabled="!selectedAccount"
        :title="
          selectedAccount
            ? `Start a new chat with ${selectedAccount.label}`
            : 'Start a new chat'
        "
        @click="startSelected"
      >
        <Icon v-if="variant === 'overview'" name="chat" :size="15" />
        <Icon v-else name="plus" :size="12" />
        <span :class="s.label">{{
          variant === "overview" ? "Start a new chat" : "New"
        }}</span>
        <span
          v-if="variant === 'overview' && selectedAccount"
          :class="s.accountHint"
        >
          {{ selectedAccount.label }}
        </span>
      </button>
      <button
        ref="triggerEl"
        type="button"
        :class="
          variant === 'overview' ? s.overviewChevron : s.sidebarChevron
        "
        aria-haspopup="menu"
        :aria-expanded="open"
        :aria-controls="menuId"
        :aria-label="
          selectedAccount
            ? `Choose account for new chat (currently ${selectedAccount.label})`
            : 'Choose account for new chat'
        "
        title="Choose account"
        @click="toggleMenu"
        @keydown="onTriggerKeydown"
      >
        <Icon
          name="chevron"
          :size="12"
          :class="[s.chevronIcon, open ? s.chevronIconOpen : '']"
        />
      </button>
    </div>

    <Teleport to="body">
      <div
        v-if="open"
        :id="menuId"
        ref="menuEl"
        :class="s.menu"
        :style="menuStyle"
        role="menu"
        aria-label="Start a new chat with account"
        @keydown="onMenuKeydown"
      >
        <div :class="s.menuLabel">Start a chat with</div>
        <button
          v-for="account in accounts"
          :key="account.id"
          type="button"
          role="menuitemradio"
          :aria-checked="account.id === selectedAccountId"
          :class="[
            s.menuItem,
            account.id === selectedAccountId ? s.menuItemActive : '',
          ]"
          :disabled="isLocked(account)"
          :title="
            isLocked(account)
              ? 'Stop the current response before switching accounts'
              : undefined
          "
          tabindex="-1"
          @click="choose(account.id)"
        >
          <span :class="s.menuIcon">
            <Icon
              :name="account.kind === 'acp' ? 'terminal' : 'key'"
              :size="14"
            />
          </span>
          <span :class="s.menuText">
            <span :class="s.menuName">{{ account.label }}</span>
            <span :class="s.menuMeta">
              {{ account.kind === "acp" ? "ACP" : "API" }} ·
              {{
                account.provider ??
                (account.kind === "acp" ? "custom" : "api")
              }}
            </span>
          </span>
          <Icon
            v-if="account.id === selectedAccountId"
            name="check"
            :size="14"
            :class="s.menuCheck"
          />
        </button>
      </div>
    </Teleport>
  </div>
</template>
