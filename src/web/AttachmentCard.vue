<script setup lang="ts">
import { css } from "../../styled-system/css";
import Icon from "./Icon.vue";
import { attachmentUrl, type AttachmentPart, type LinkPart } from "./api";

defineProps<{ part: AttachmentPart | LinkPart }>();

function formatBytes(size: number): string {
  if (!Number.isFinite(size) || size < 0) return "";
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}

const s = {
  card: css({
    display: "flex",
    alignItems: "center",
    gap: "10px",
    width: "100%",
    minWidth: 0,
    px: "10px",
    py: "8px",
    minHeight: { base: "44px", md: "auto" },
    border: "1px solid token(colors.line.subtle)",
    borderRadius: "10px",
    bg: "surface.panel",
    color: "inherit",
    textDecoration: "none",
    whiteSpace: "normal",
    textAlign: "left",
    transition: "border-color 0.15s, background 0.15s",
    _hover: { borderColor: "accent.lineStrong", bg: "surface.raised" },
  }),
  icon: css({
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
  text: css({ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: "2px" }),
  name: css({
    fontSize: "12.5px",
    fontWeight: "500",
    color: "ink.strong",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  }),
  meta: css({
    fontFamily: "mono",
    fontSize: "12px",
    color: "ink.muted",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  }),
  action: css({ color: "ink.muted", flexShrink: 0 }),
  imageFigure: css({
    m: 0,
    display: "flex",
    flexDirection: "column",
    gap: "6px",
    maxWidth: "100%",
    whiteSpace: "normal",
  }),
  imageLink: css({
    display: "block",
    borderRadius: "10px",
    overflow: "hidden",
    border: "1px solid token(colors.line.subtle)",
    bg: "surface.panel",
    maxWidth: "100%",
  }),
  image: css({
    display: "block",
    maxWidth: "100%",
    maxHeight: "320px",
    width: "auto",
    height: "auto",
    objectFit: "contain",
  }),
  caption: css({
    fontFamily: "mono",
    fontSize: "12px",
    color: "ink.muted",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  }),
  mediaCard: css({
    display: "flex",
    flexDirection: "column",
    gap: "8px",
    p: "10px",
    border: "1px solid token(colors.line.subtle)",
    borderRadius: "10px",
    bg: "surface.panel",
    whiteSpace: "normal",
    maxWidth: "100%",
  }),
  mediaHead: css({ display: "flex", alignItems: "center", gap: "10px", minWidth: 0 }),
  audio: css({ width: "100%", minWidth: "220px", maxWidth: "100%" }),
  video: css({
    display: "block",
    maxWidth: "100%",
    maxHeight: "320px",
    borderRadius: "10px",
    border: "1px solid token(colors.line.subtle)",
    bg: "surface.panel",
    whiteSpace: "normal",
  }),
};
</script>

<template>
  <a
    v-if="part.type === 'link'"
    :href="part.uri"
    target="_blank"
    rel="noopener noreferrer"
    :class="s.card"
    :title="part.uri"
  >
    <span :class="s.icon"><Icon name="link" :size="15" /></span>
    <span :class="s.text">
      <span :class="s.name">{{ part.name }}</span>
      <span :class="s.meta">{{ part.description || part.uri }}</span>
    </span>
    <Icon name="external" :size="13" :class="s.action" />
  </a>
  <figure v-else-if="part.kind === 'image'" :class="s.imageFigure">
    <a
      :href="attachmentUrl(part.attachmentId)"
      target="_blank"
      rel="noopener noreferrer"
      :class="s.imageLink"
    >
      <img
        :src="attachmentUrl(part.attachmentId)"
        :alt="part.name"
        loading="lazy"
        :class="s.image"
      />
    </a>
    <figcaption :class="s.caption">
      {{ part.name }} · {{ formatBytes(part.size) }}
    </figcaption>
  </figure>
  <div v-else-if="part.kind === 'audio'" :class="s.mediaCard">
    <div :class="s.mediaHead">
      <span :class="s.icon"><Icon name="file" :size="15" /></span>
      <span :class="s.text">
        <span :class="s.name">{{ part.name }}</span>
        <span :class="s.meta"
          >{{ part.mimeType }} · {{ formatBytes(part.size) }}</span
        >
      </span>
    </div>
    <audio
      :src="attachmentUrl(part.attachmentId)"
      controls
      preload="metadata"
      :class="s.audio"
    ></audio>
  </div>
  <video
    v-else-if="part.kind === 'video'"
    :src="attachmentUrl(part.attachmentId)"
    controls
    playsinline
    preload="metadata"
    :class="s.video"
  ></video>
  <a
    v-else
    :href="attachmentUrl(part.attachmentId, true)"
    target="_blank"
    rel="noopener noreferrer"
    :class="s.card"
    :title="`Download ${part.name}`"
  >
    <span :class="s.icon"><Icon name="file" :size="15" /></span>
    <span :class="s.text">
      <span :class="s.name">{{ part.name }}</span>
      <span :class="s.meta"
        >{{ part.mimeType }} · {{ formatBytes(part.size) }}</span
      >
    </span>
    <Icon name="download" :size="14" :class="s.action" />
  </a>
</template>
