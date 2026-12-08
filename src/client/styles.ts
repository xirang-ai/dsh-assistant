/**
 * 面板样式。
 *
 * 只做两件事：颜色全部取宿主 token（AGENTS.md R24.2），版式靠间距与层级
 * （R24.3）。所有选择器都收在 `assistant-` 前缀下，不碰宿主其他区域；
 * 没有外部字体、没有 CSS 框架、没有 `!important`。
 *
 * @module
 */
export const STYLES = `
.assistant-root {
  position: relative;
  height: 100%;
  container-type: inline-size;
  min-height: 0;
  overflow: hidden;
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
  font-size: 13px;
  line-height: 1.5;
  color-scheme: light;
  -webkit-font-smoothing: antialiased;
}

body[data-ds-dark-theme] .assistant-root {
  color-scheme: dark;
}

.assistant-root :focus-visible {
  outline: 2px solid var(--dsw-alias-state-business-primary);
  outline-offset: 2px;
}

/* ---------- 首页 ---------- */

.assistant-home {
  --assistant-wave-core: var(--dsw-alias-label-primary);
  --assistant-wave-glow: var(--dsw-alias-state-business-primary);
  --assistant-wave-faint: var(--dsw-alias-label-tertiary);
  position: relative;
  height: 100%;
  min-height: 0;
  overflow: hidden;
  isolation: isolate;
  background: var(--dsw-alias-bg-base);
}

.assistant-home-aura {
  position: absolute;
  inset: 0;
  z-index: 0;
  pointer-events: none;
  background:
    radial-gradient(48% 44% at 50% 54%, color-mix(in srgb, var(--dsw-alias-state-business-primary) 10%, transparent) 0%, transparent 72%),
    radial-gradient(34% 32% at 76% 16%, color-mix(in srgb, var(--dsw-alias-state-business-primary) 6%, transparent) 0%, transparent 70%);
}

.assistant-wave {
  position: absolute;
  inset: 0;
  z-index: 1;
  display: block;
  width: 100%;
  height: 100%;
}

.assistant-home-bar {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  z-index: 3;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 22px 26px;
  pointer-events: none;
}

.assistant-home-bar > * {
  pointer-events: auto;
}

.assistant-root .assistant-settings-button {
  width: 38px;
  height: 38px;
  flex: none;
  padding: 0;
  justify-content: center;
  border: 1px solid color-mix(in srgb, var(--dsw-alias-border-l2) 80%, transparent);
  border-radius: 999px;
  background: color-mix(in srgb, var(--dsw-alias-bg-layer-1) 70%, transparent);
  color: var(--dsw-alias-label-secondary);
  backdrop-filter: blur(12px);
  -webkit-backdrop-filter: blur(12px);
}

.assistant-root .assistant-settings-button:hover {
  border-color: color-mix(in srgb, var(--dsw-alias-state-business-primary) 34%, var(--dsw-alias-border-l2));
  background: color-mix(in srgb, var(--dsw-alias-bg-layer-1) 88%, transparent);
  color: var(--dsw-alias-label-primary);
}

.assistant-home-voice {
  position: absolute;
  left: 26px;
  bottom: 24px;
  z-index: 3;
  display: flex;
  flex-direction: row;
  align-items: stretch;
  gap: 8px;
  width: min(372px, calc(100% - 52px));
}

.assistant-home-persona {
  display: flex;
  min-width: 0;
  flex: 1;
}

.assistant-home-caption {
  margin-left: 2px;
  color: var(--dsw-alias-label-tertiary);
  font-size: 10px;
  font-weight: 600;
  letter-spacing: 0.18em;
  line-height: 1;
}

.assistant-voice-anchor {
  display: flex;
  width: 100%;
}

.assistant-voice-trigger {
  display: flex;
  align-items: center;
  gap: 12px;
  width: 100%;
  min-width: 0;
  padding: 10px 12px 10px 14px;
  border: 1px solid color-mix(in srgb, var(--dsw-alias-border-l2) 90%, transparent);
  border-radius: 13px;
  background: color-mix(in srgb, var(--dsw-alias-bg-layer-1) 74%, transparent);
  color: var(--dsw-alias-label-primary);
  font: inherit;
  text-align: left;
  cursor: pointer;
  backdrop-filter: blur(14px);
  -webkit-backdrop-filter: blur(14px);
  transition: border-color 140ms ease, background-color 140ms ease;
}

.assistant-voice-trigger:hover {
  border-color: color-mix(in srgb, var(--dsw-alias-state-business-primary) 30%, var(--dsw-alias-border-l2));
  background: color-mix(in srgb, var(--dsw-alias-bg-layer-1) 90%, transparent);
}

.assistant-voice-glyph {
  display: flex;
  align-items: center;
  justify-content: center;
  flex: none;
  color: var(--dsw-alias-state-business-primary);
}

.assistant-voice-trigger .assistant-persona-avatar {
  width: 36px;
  height: 36px;
  border-radius: 10px;
  font-size: 15px;
}

.assistant-glyph {
  display: inline-flex;
  align-items: flex-end;
  gap: 2px;
  width: 26px;
  height: 22px;
  color: var(--dsw-alias-state-business-primary);
}

.assistant-glyph-bar {
  width: 4px;
  min-height: 2px;
  border-radius: 999px;
  background: currentColor;
}

.assistant-voice-copy {
  display: flex;
  flex-direction: column;
  min-width: 0;
  flex: 1;
}

.assistant-voice-name {
  font-size: 13px;
  font-weight: 600;
  line-height: 1.3;
}

.assistant-voice-tone {
  margin-top: 1px;
  overflow: hidden;
  color: var(--dsw-alias-label-tertiary);
  font-size: 11px;
  line-height: 1.35;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.assistant-voice-chevron {
  flex: none;
  color: var(--dsw-alias-label-tertiary);
  transition: transform 140ms ease, color 140ms ease;
}

.assistant-voice-trigger[aria-expanded='true'] .assistant-voice-chevron {
  transform: rotate(180deg);
  color: var(--dsw-alias-label-secondary);
}

.assistant-voice-menu {
  width: 100%;
  min-width: 0;
  max-height: min(320px, 56vh);
  overflow-y: auto;
  padding: 6px;
  border: 1px solid color-mix(in srgb, var(--dsw-alias-border-l2) 90%, transparent);
  background: var(--dsw-alias-bg-layer-1);
  box-shadow: var(--dsw-elevation-prominent);
}

.assistant-persona-option {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  min-width: 0;
  padding: 2px 0;
}

.assistant-persona-option .assistant-persona-avatar {
  width: 30px;
  height: 30px;
  border-radius: 9px;
  font-size: 12px;
}

.assistant-persona-option-badge {
  display: grid;
  place-items: center;
  width: 30px;
  height: 30px;
  flex: none;
  border-radius: 9px;
  background: color-mix(in srgb, var(--dsw-alias-state-business-primary) 8%, transparent);
  color: var(--dsw-alias-label-tertiary);
}

.assistant-persona-option-copy {
  display: flex;
  min-width: 0;
  flex: 1;
  flex-direction: column;
  gap: 2px;
}

.assistant-persona-option-name {
  overflow: hidden;
  font-size: 13px;
  font-weight: 600;
  line-height: 1.35;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.assistant-persona-option-role {
  overflow: hidden;
  color: var(--dsw-alias-label-tertiary);
  font-size: 11px;
  line-height: 1.35;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.assistant-history-button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 46px;
  flex: none;
  border: 1px solid color-mix(in srgb, var(--dsw-alias-border-l2) 90%, transparent);
  border-radius: 13px;
  background: color-mix(in srgb, var(--dsw-alias-bg-layer-1) 74%, transparent);
  color: var(--dsw-alias-label-secondary);
  cursor: pointer;
  backdrop-filter: blur(14px);
  -webkit-backdrop-filter: blur(14px);
  transition: border-color 140ms ease, background-color 140ms ease;
}

.assistant-history-button:hover:not(:disabled) {
  border-color: color-mix(in srgb, var(--dsw-alias-state-business-primary) 30%, var(--dsw-alias-border-l2));
  background: color-mix(in srgb, var(--dsw-alias-bg-layer-1) 90%, transparent);
  color: var(--dsw-alias-label-primary);
}

.assistant-history-button:disabled {
  cursor: not-allowed;
  opacity: 0.5;
}

.assistant-history-icon {
  width: 19px;
  height: 19px;
}

.assistant-history-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
  max-height: min(52vh, 440px);
  padding: 2px;
  overflow-y: auto;
  scrollbar-width: thin;
}

.assistant-history-empty {
  margin: 0;
  padding: 26px 12px;
  color: var(--dsw-alias-label-tertiary);
  font-size: 13px;
  line-height: 1.7;
  text-align: center;
}

.assistant-home-version {
  position: absolute;
  right: 26px;
  bottom: 25px;
  z-index: 3;
  color: var(--dsw-alias-label-tertiary);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  line-height: 1;
}

/* ---------- 设置页 ---------- */

.assistant-settings {
  display: grid;
  grid-template-columns: 252px minmax(0, 1fr);
  height: 100%;
  min-height: 0;
  overflow: hidden;
  background: var(--dsw-alias-bg-base);
}

.assistant-settings-rail {
  display: flex;
  flex-direction: column;
  min-height: 0;
  padding: 14px 14px 18px;
  overflow-y: auto;
  border-right: 1px solid var(--dsw-alias-border-l2);
  background: color-mix(in srgb, var(--dsw-alias-bg-layer-1) 55%, var(--dsw-alias-bg-base));
}

.assistant-root .assistant-back-button {
  align-self: flex-start;
  height: 30px;
  margin-left: -8px;
  padding: 0 8px;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  font-weight: 500;
}

.assistant-root .assistant-back-button:hover {
  color: var(--dsw-alias-label-primary);
}

.assistant-settings-heading {
  padding: 10px 8px 18px;
}

.assistant-settings-title {
  margin: 0;
  font-size: 18px;
  font-weight: 600;
  letter-spacing: -0.01em;
  line-height: 1.25;
}

.assistant-settings-subtitle {
  margin: 5px 0 0;
  color: var(--dsw-alias-label-tertiary);
  font-size: 12px;
  line-height: 1.55;
}

.assistant-settings-tabs {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.assistant-settings-tab {
  position: relative;
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  height: 36px;
  padding: 0 10px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 13px;
  text-align: left;
  cursor: pointer;
  transition: background-color 120ms ease, color 120ms ease;
}

.assistant-settings-tab:hover {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
}

.assistant-settings-tab.is-active {
  background: color-mix(in srgb, var(--dsw-alias-state-business-primary) 9%, transparent);
  color: var(--dsw-alias-label-primary);
  font-weight: 500;
}

.assistant-settings-tab.is-active::before {
  content: '';
  position: absolute;
  left: 0;
  top: 9px;
  bottom: 9px;
  width: 2px;
  border-radius: 2px;
  background: var(--dsw-alias-state-business-primary);
}

.assistant-settings-tab-icon {
  display: inline-flex;
  flex: none;
  color: var(--dsw-alias-label-tertiary);
}

.assistant-settings-tab.is-active .assistant-settings-tab-icon {
  color: var(--dsw-alias-state-business-primary);
}

.assistant-settings-tab-label {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.assistant-settings-content {
  min-width: 0;
  min-height: 0;
  padding: 30px 36px 48px;
  overflow-y: auto;
  overflow-x: hidden;
}

.assistant-pane {
  width: 100%;
  max-width: 760px;
  margin: 0 auto;
}

.assistant-pane-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  margin-bottom: 24px;
}

.assistant-pane-heading {
  min-width: 0;
}

.assistant-pane-title {
  margin: 0;
  font-size: 15px;
  font-weight: 600;
  letter-spacing: -0.005em;
  line-height: 1.35;
}

.assistant-pane-description {
  max-width: 58ch;
  margin: 6px 0 0;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  line-height: 1.65;
}

.assistant-pane-action {
  flex: none;
  padding-top: 1px;
}

/* ---------- Cosy Voice ---------- */

.assistant-pending {
  display: flex;
  align-items: flex-start;
  gap: 14px;
  padding: 16px 18px;
  border: 1px dashed color-mix(in srgb, var(--dsw-alias-state-business-primary) 22%, var(--dsw-alias-border-l2));
  border-radius: 14px;
  background: color-mix(in srgb, var(--dsw-alias-state-business-primary) 4%, var(--dsw-alias-bg-layer-1));
}

.assistant-pending-icon {
  display: grid;
  place-items: center;
  width: 36px;
  height: 36px;
  flex: none;
  border-radius: 10px;
  background: color-mix(in srgb, var(--dsw-alias-state-business-primary) 10%, transparent);
  color: var(--dsw-alias-state-business-primary);
}

.assistant-pending-copy {
  min-width: 0;
}

.assistant-pending-title {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  font-size: 13px;
  font-weight: 600;
  line-height: 1.45;
}

.assistant-pending-body {
  max-width: 60ch;
  margin: 5px 0 0;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  line-height: 1.65;
}

.assistant-pane-section {
  margin-top: 30px;
}

.assistant-block-title {
  margin: 0 0 10px;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  font-weight: 600;
  letter-spacing: 0.04em;
  line-height: 1.4;
}

.assistant-inline-state {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 14px 2px;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
}

.assistant-mono {
  font-family: var(--dsw-alias-font-mono, ui-monospace, SFMono-Regular, Menlo, monospace);
  font-size: 12px;
}

.assistant-notice {
  padding: 12px 14px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 12px;
  background: var(--dsw-alias-bg-layer-2);
}

.assistant-notice[data-tone='warn'] {
  border-color: var(--dsw-alias-state-warn-tertiary);
}

.assistant-notice[data-tone='danger'] {
  border-color: var(--dsw-alias-state-error-primary);
}

.assistant-notice-text {
  min-width: 0;
}

.assistant-notice-title {
  margin: 0;
  font-size: 13px;
  font-weight: 600;
  line-height: 1.45;
}

.assistant-notice[data-tone='danger'] .assistant-notice-title {
  color: var(--dsw-alias-state-error-primary);
}

.assistant-notice-body {
  margin: 4px 0 0;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  line-height: 1.6;
  overflow-wrap: anywhere;
}

/* ---------- Cosy Voice ---------- */

.assistant-cosy {
  display: flex;
  flex-direction: column;
  gap: 0;
}

.assistant-section-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 10px;
}

.assistant-section-head .assistant-block-title {
  margin: 0;
}

.assistant-checked-at {
  color: var(--dsw-alias-label-tertiary);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  line-height: 1.4;
}

.assistant-lights {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 22px;
  margin: 0;
  padding: 14px 16px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 12px;
  background: var(--dsw-alias-bg-layer-2);
  list-style: none;
}

.assistant-light {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.assistant-light-name {
  color: var(--dsw-alias-label-primary);
  font-size: 13px;
  line-height: 1.5;
}

.assistant-light-state {
  color: var(--dsw-alias-label-tertiary);
  font-size: 12px;
  line-height: 1.5;
}

.assistant-failures {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin: 12px 0 0;
  padding: 0;
  list-style: none;
}

.assistant-failures > li {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding-left: 10px;
  border-left: 2px solid var(--dsw-alias-state-error-primary);
}

.assistant-failure-name {
  color: var(--dsw-alias-label-primary);
  font-size: 13px;
  font-weight: 600;
  line-height: 1.5;
}

.assistant-failure-code {
  color: var(--dsw-alias-state-error-primary);
  font-size: 12px;
  font-weight: 500;
  line-height: 1.5;
}

.assistant-failure-detail {
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  line-height: 1.6;
  overflow-wrap: anywhere;
}

.assistant-notice-inline {
  margin: 10px 0 0;
  color: var(--dsw-alias-state-warn-primary);
  font-size: 12px;
  line-height: 1.6;
}

.assistant-provider {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-bottom: 18px;
}

.assistant-form {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.assistant-target {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 14px 16px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 12px;
  background: var(--dsw-alias-bg-layer-2);
}

.assistant-target .assistant-block-title {
  margin: 0;
}

.assistant-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}

.assistant-field-label {
  color: var(--dsw-alias-label-primary);
  font-size: 13px;
  font-weight: 500;
  line-height: 1.5;
}

.assistant-field-row {
  display: flex;
  align-items: flex-start;
  gap: 8px;
}

.assistant-field-row > :first-child {
  flex: 1 1 auto;
  min-width: 0;
}

.assistant-field-hint {
  margin: 0;
  color: var(--dsw-alias-label-tertiary);
  font-size: 12px;
  line-height: 1.6;
}

.assistant-secret {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.assistant-secret > :first-child {
  flex: 1;
  min-width: 0;
}

.assistant-field-error {
  margin: 0;
  color: var(--dsw-alias-state-error-primary);
  font-size: 12px;
  line-height: 1.6;
}

.assistant-field-warn {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  margin: 0;
  color: var(--dsw-alias-state-warn-primary);
  font-size: 12px;
  line-height: 1.6;
}

.assistant-combobox {
  position: relative;
  min-width: 0;
}

.assistant-combobox-control {
  position: relative;
  display: flex;
  align-items: center;
  min-width: 0;
}

.assistant-combobox-control > :first-child {
  flex: 1;
  min-width: 0;
}

.assistant-combobox-control > :first-child input {
  padding-right: 34px;
}

.assistant-combobox-control .assistant-combobox-toggle {
  position: absolute;
  right: 4px;
  top: 50%;
  width: 24px;
  min-width: 24px;
  height: 24px;
  padding: 0;
  transform: translateY(-50%);
  color: var(--dsw-alias-label-tertiary);
}

.assistant-combobox-control .assistant-combobox-toggle:hover {
  color: var(--dsw-alias-label-primary);
}

.assistant-combobox-popover {
  position: absolute;
  z-index: 40;
  top: calc(100% + 4px);
  left: 0;
  right: 0;
  max-height: 280px;
  overflow-y: auto;
  padding: 6px;
  border: 1px solid color-mix(in srgb, var(--dsw-alias-border-l2) 90%, transparent);
  border-radius: 10px;
  background: var(--dsw-alias-bg-layer-1);
  box-shadow: var(--dsw-elevation-prominent);
}

.assistant-combobox-option {
  display: flex;
  width: 100%;
  align-items: center;
  gap: 8px;
  padding: 7px 8px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font: inherit;
  line-height: 1.5;
  text-align: left;
  cursor: pointer;
}

.assistant-combobox-option.is-active,
.assistant-combobox-option:hover {
  background: var(--dsw-alias-interactive-bg-hover);
}

.assistant-combobox-option[aria-selected='true'] {
  color: var(--dsw-alias-state-business-primary);
  font-weight: 500;
}

.assistant-combobox-option-label {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.assistant-combobox-empty {
  margin: 0;
  padding: 8px;
  color: var(--dsw-alias-label-tertiary);
  font-size: 12px;
  line-height: 1.6;
}

.assistant-runtime {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  padding: 12px 14px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 12px;
  background: var(--dsw-alias-bg-layer-2);
}

.assistant-runtime[data-tone='warn'] {
  border-color: var(--dsw-alias-state-warn-tertiary);
}

.assistant-runtime-label {
  color: var(--dsw-alias-label-primary);
  font-size: 13px;
  font-weight: 500;
  line-height: 1.5;
}

.assistant-runtime-body {
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  line-height: 1.5;
}

.assistant-runtime-detail,
.assistant-runtime-hint {
  flex-basis: 100%;
  margin: 0;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  line-height: 1.6;
  overflow-wrap: anywhere;
}

.assistant-runtime-hint {
  color: var(--dsw-alias-label-tertiary);
}

.assistant-command {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-basis: 100%;
  min-width: 0;
}

.assistant-command .assistant-mono {
  flex: 1 1 auto;
  min-width: 0;
  padding: 6px 10px;
  border-radius: 8px;
  background: var(--dsw-alias-bg-layer-3);
  font-size: 12px;
  overflow-x: auto;
  white-space: nowrap;
}

.assistant-actions {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-top: 18px;
}

.assistant-cta-guard {
  display: inline-flex;
}

.assistant-copy {
  margin: 0;
  color: var(--dsw-alias-label-secondary);
  font-size: 13px;
  line-height: 1.6;
}

.assistant-prompt-preview {
  max-height: 260px;
  margin: 0;
  padding: 12px 14px;
  overflow: auto;
  border-radius: 10px;
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-secondary);
  font-family: var(--dsw-alias-font-mono, ui-monospace, SFMono-Regular, Menlo, monospace);
  font-size: 12px;
  line-height: 1.6;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.assistant-home-leading {
  display: flex;
  align-items: center;
  gap: 14px;
  min-width: 0;
}

@media (max-width: 560px) {
  .assistant-lights {
    flex-direction: column;
    gap: 8px;
  }

  .assistant-field-row {
    flex-direction: column;
  }

  .assistant-field-row > :first-child {
    width: 100%;
  }
}

/* ---------- 音色管理 ---------- */

.assistant-voice-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.assistant-voice-row {
  display: flex;
  align-items: center;
  gap: 14px;
  width: 100%;
  padding: 12px 14px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 12px;
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
  font: inherit;
  text-align: left;
  cursor: pointer;
  transition: border-color 130ms ease, background-color 130ms ease;
}

.assistant-voice-row:hover {
  border-color: color-mix(in srgb, var(--dsw-alias-state-business-primary) 28%, var(--dsw-alias-border-l2));
  background: color-mix(in srgb, var(--dsw-alias-state-business-primary) 3%, var(--dsw-alias-bg-layer-1));
}

.assistant-voice-row.is-active {
  border-color: color-mix(in srgb, var(--dsw-alias-state-business-primary) 52%, var(--dsw-alias-border-l2));
  background: color-mix(in srgb, var(--dsw-alias-state-business-primary) 6%, var(--dsw-alias-bg-layer-1));
}

.assistant-voice-row-glyph {
  display: grid;
  place-items: center;
  width: 38px;
  height: 38px;
  flex: none;
  border-radius: 10px;
  background: color-mix(in srgb, var(--dsw-alias-state-business-primary) 7%, transparent);
}

.assistant-voice-row-copy {
  display: flex;
  flex-direction: column;
  min-width: 0;
  flex: 1;
}

.assistant-voice-row-head {
  display: flex;
  align-items: baseline;
  gap: 8px;
  flex-wrap: wrap;
}

.assistant-voice-row-name {
  font-size: 13px;
  font-weight: 600;
  line-height: 1.4;
}

.assistant-voice-row-tone {
  color: var(--dsw-alias-label-tertiary);
  font-size: 11px;
  line-height: 1.4;
}

.assistant-voice-row-desc {
  margin-top: 3px;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  line-height: 1.55;
}

.assistant-voice-row-check {
  display: grid;
  place-items: center;
  width: 20px;
  height: 20px;
  flex: none;
  color: var(--dsw-alias-state-business-primary);
}

.assistant-pane-hint {
  margin: 12px 0 0;
  color: var(--dsw-alias-label-tertiary);
  font-size: 12px;
  line-height: 1.6;
}

/* ---------- 空态 ---------- */

.assistant-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 14px;
  max-width: 520px;
  margin: 44px auto 0;
  padding: 36px 32px;
  border: 1px dashed color-mix(in srgb, var(--dsw-alias-label-tertiary) 34%, transparent);
  border-radius: 16px;
  background: color-mix(in srgb, var(--dsw-alias-bg-layer-1) 60%, var(--dsw-alias-bg-base));
  text-align: center;
}

.assistant-empty-icon {
  display: grid;
  place-items: center;
  width: 48px;
  height: 48px;
  flex: none;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 14px;
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-secondary);
}

.assistant-empty-copy {
  min-width: 0;
}

.assistant-empty-title {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  flex-wrap: wrap;
  font-size: 14px;
  font-weight: 600;
  line-height: 1.45;
}

.assistant-empty-body {
  max-width: 44ch;
  margin: 6px auto 0;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  line-height: 1.65;
}

/* ---------- 窄面板 ---------- */

@container (max-width: 900px) {
  .assistant-settings {
    grid-template-columns: minmax(0, 1fr);
    grid-template-rows: auto minmax(0, 1fr);
  }

  .assistant-settings-rail {
    max-height: none;
    padding: 10px 16px 0;
    overflow: visible;
    border-right: 0;
    border-bottom: 1px solid var(--dsw-alias-border-l2);
  }

  .assistant-settings-heading {
    padding: 4px 6px 10px;
  }

  .assistant-settings-tabs {
    flex-direction: row;
    flex-wrap: wrap;
    gap: 2px 4px;
    padding-bottom: 8px;
  }

  .assistant-settings-tab {
    width: auto;
    flex: 0 0 auto;
    padding: 0 10px;
  }

  .assistant-settings-tab.is-active::before {
    left: 10px;
    right: 10px;
    top: auto;
    bottom: 2px;
    width: auto;
    height: 2px;
  }

  .assistant-settings-content {
    padding: 22px 20px 40px;
  }
}

@container (max-width: 560px) {
  .assistant-home-bar {
    padding: 16px 18px;
  }

  .assistant-home-voice {
    left: 18px;
    bottom: 18px;
    width: calc(100% - 36px);
  }

  .assistant-home-version {
    display: none;
  }

  .assistant-settings-content {
    padding: 18px 14px 32px;
  }

  .assistant-empty {
    margin-top: 24px;
    padding: 28px 20px;
  }
}

@container (max-width: 400px) {
  .assistant-pane-head {
    flex-direction: column;
    gap: 10px;
  }
}


/* ---------- 音色管理（真实目录） ---------- */

.assistant-voice-toolbar {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  flex-wrap: wrap;
  gap: 8px;
}

.assistant-voice-filters {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
  margin-bottom: 14px;
}

.assistant-voice-language-filter {
  margin-top: -4px;
  margin-bottom: 10px;
}

/* 内置音色开关：说明文字用辅助字号，开关本身保持官方尺寸。 */
.assistant-voice-builtin-toggle {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  margin: -4px 0 12px;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
}

.assistant-voice-builtin-toggle .assistant-field-hint {
  margin: 0;
}

.assistant-voice-search {
  flex: 1 1 220px;
  min-width: 180px;
}

.assistant-voice-count {
  margin-left: auto;
  color: var(--dsw-alias-label-tertiary);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  line-height: 1.4;
}

.assistant-voice-cards {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.assistant-voice-card {
  display: flex;
  align-items: flex-start;
  gap: 14px;
  padding: 14px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 14px;
  background: var(--dsw-alias-bg-layer-1);
}

.assistant-voice-card-glyph {
  display: grid;
  place-items: center;
  width: 42px;
  height: 42px;
  flex: none;
  border-radius: 11px;
  background: color-mix(in srgb, var(--dsw-alias-state-business-primary) 7%, transparent);
}

.assistant-voice-card-main {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
  flex: 1;
}

.assistant-voice-card-head {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 7px;
}

.assistant-voice-card-name {
  font-size: 13px;
  font-weight: 600;
  line-height: 1.4;
  overflow-wrap: anywhere;
}

.assistant-voice-card-desc {
  margin: 2px 0 0;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  line-height: 1.55;
  overflow-wrap: anywhere;
}

.assistant-voice-card-meta {
  margin: 2px 0 0;
  color: var(--dsw-alias-label-tertiary);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  line-height: 1.6;
  overflow-wrap: anywhere;
}

.assistant-voice-card-reason {
  display: flex;
  align-items: center;
  gap: 6px;
  margin: 3px 0 0;
  color: var(--dsw-alias-state-warn-primary);
  font-size: 12px;
  line-height: 1.5;
}

.assistant-voice-card-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 4px;
}

.assistant-voice-card-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  flex-wrap: wrap;
  gap: 6px;
  flex: none;
  max-width: 260px;
}

/* ---------- 试听与表单 ---------- */

.assistant-audition {
  display: flex;
  flex-direction: column;
  gap: 12px;
  margin-top: 18px;
  padding: 16px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 14px;
  background: var(--dsw-alias-bg-layer-2);
}

.assistant-audition-head-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}

.assistant-voice-cards > .assistant-audition {
  margin-top: 0;
}

.assistant-audition-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}

.assistant-audition-title {
  margin: 0;
  font-size: 13px;
  font-weight: 600;
  line-height: 1.4;
}

.assistant-audition-subtitle {
  margin: 3px 0 0;
  color: var(--dsw-alias-label-tertiary);
  font-size: 12px;
  line-height: 1.5;
}

.assistant-audition-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}

.assistant-audition-status {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  line-height: 1.4;
}

.assistant-audition-audio {
  width: 100%;
  height: 36px;
}

.assistant-textarea {
  box-sizing: border-box;
  width: 100%;
  min-height: 72px;
  padding: 9px 11px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 10px;
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 13px;
  line-height: 1.6;
  resize: vertical;
}

.assistant-textarea:focus-visible {
  border-color: var(--dsw-alias-state-business-primary);
  outline: none;
}

.assistant-textarea:disabled {
  color: var(--dsw-alias-label-tertiary);
  cursor: not-allowed;
  opacity: 0.7;
}

.assistant-form-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 14px;
}

/* 复刻弹窗要放下模型 ID、时长提示与绑定说明，比默认弹窗宽一档。 */
div.assistant-clone-modal {
  width: min(560px, calc(100vw - 32px));
}

.assistant-field.is-wide {
  grid-column: 1 / -1;
}

.assistant-file-input {
  width: 100%;
  padding: 8px 10px;
  border: 1px dashed var(--dsw-alias-border-l2);
  border-radius: 10px;
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 12px;
}

/* 拖拽上传区：整块可点击，拖入时用品牌色描边表达可投放。 */
.assistant-dropzone-wrap {
  display: flex;
  flex-direction: column;
  gap: 8px;
  width: 100%;
}

.assistant-dropzone {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 6px;
  width: 100%;
  padding: 22px 16px;
  border: 1px dashed var(--dsw-alias-border-l2);
  border-radius: 12px;
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  text-align: center;
  cursor: pointer;
}

.assistant-dropzone:hover,
.assistant-dropzone[data-dragging='true'] {
  border-color: var(--dsw-alias-state-business-primary);
  background: var(--dsw-alias-interactive-bg-hover);
}

.assistant-dropzone:focus-visible {
  outline: none;
  box-shadow: 0 0 0 2px var(--dsw-alias-state-focus-ring);
}

.assistant-dropzone:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}

.assistant-dropzone-icon {
  display: flex;
  color: var(--dsw-alias-state-business-primary);
}

.assistant-dropzone-title {
  color: var(--dsw-alias-label-primary);
  font-size: 13px;
}

.assistant-dropzone-hint {
  color: var(--dsw-alias-label-tertiary);
  font-size: 12px;
}

.assistant-dropzone-actions {
  display: flex;
  gap: 8px;
}

.assistant-notice {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}

.assistant-notice-text {
  flex: 1;
}

@container (max-width: 640px) {
  .assistant-voice-card {
    flex-wrap: wrap;
  }

  .assistant-voice-card-main {
    flex: 1 1 220px;
  }

  .assistant-voice-card-actions {
    justify-content: flex-start;
    max-width: none;
    width: 100%;
    padding-left: 56px;
  }

  .assistant-form-grid {
    grid-template-columns: minmax(0, 1fr);
  }

  .assistant-voice-toolbar {
    justify-content: flex-start;
  }

  .assistant-voice-count {
    margin-left: 0;
  }
}


.assistant-dropzone-input {
  display: none;
}


/* ---------- 首页：三盏灯、对话、按住说话 ---------- */

.assistant-home .assistant-lights {
  gap: 10px;
  padding: 0;
  border: 0;
  border-radius: 0;
  background: none;
}

.assistant-home .assistant-light {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  padding: 0;
  border: 0;
  border-radius: 999px;
  background: none;
  cursor: pointer;
}

.assistant-home .assistant-light:hover {
  background: color-mix(in srgb, var(--dsw-alias-bg-layer-1) 72%, transparent);
}

.assistant-home .assistant-light:focus-visible {
  outline: 2px solid var(--dsw-alias-state-focus-ring, var(--dsw-alias-border-l3));
  outline-offset: 2px;
}

.assistant-bubble {
  max-width: 84%;
  padding: 9px 13px;
  border: 1px solid color-mix(in srgb, var(--dsw-alias-border-l2) 70%, transparent);
  border-radius: 14px;
  background: color-mix(in srgb, var(--dsw-alias-bg-layer-1) 86%, transparent);
  backdrop-filter: blur(12px);
  -webkit-backdrop-filter: blur(12px);
}

.assistant-bubble.is-user {
  align-self: flex-end;
  border-color: color-mix(in srgb, var(--dsw-alias-state-business-primary) 26%, transparent);
  background: color-mix(in srgb, var(--dsw-alias-state-business-primary) 8%, var(--dsw-alias-bg-layer-1));
}

.assistant-bubble.is-assistant {
  align-self: flex-start;
}

.assistant-bubble-text {
  margin: 0;
  color: var(--dsw-alias-label-primary);
  font-size: 13px;
  line-height: 1.7;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.assistant-bubble-note {
  margin: 6px 0 0;
  color: var(--dsw-alias-label-tertiary);
  font-size: 12px;
  line-height: 1.5;
}

.assistant-home-bottom {
  position: static;
}

.assistant-talk {
  position: absolute;
  left: 50%;
  bottom: 58px;
  z-index: 3;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  transform: translateX(-50%);
}

.assistant-talk-key {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 9px;
  padding: 8px 16px;
  border: 1px solid color-mix(in srgb, var(--dsw-alias-border-l2) 90%, transparent);
  border-radius: 999px;
  background: color-mix(in srgb, var(--dsw-alias-bg-layer-1) 80%, transparent);
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 12px;
  line-height: 1.4;
  letter-spacing: 0.02em;
  cursor: pointer;
  backdrop-filter: blur(12px);
  -webkit-backdrop-filter: blur(12px);
  transition: border-color 140ms ease, background-color 140ms ease, color 140ms ease;
  user-select: none;
  touch-action: none;
}

.assistant-talk-key:hover:not(:disabled) {
  border-color: color-mix(in srgb, var(--dsw-alias-state-business-primary) 36%, var(--dsw-alias-border-l2));
  color: var(--dsw-alias-label-primary);
}

.assistant-talk-key.is-active {
  border-color: color-mix(in srgb, var(--dsw-alias-state-business-primary) 62%, transparent);
  background: color-mix(in srgb, var(--dsw-alias-state-business-primary) 12%, var(--dsw-alias-bg-layer-1));
  color: var(--dsw-alias-label-primary);
}

.assistant-talk-key:disabled {
  cursor: not-allowed;
  opacity: 0.55;
}

.assistant-talk-key:focus-visible {
  outline: 2px solid var(--dsw-alias-state-focus-ring, var(--dsw-alias-border-l3));
  outline-offset: 2px;
}

.assistant-mic-ring {
  position: absolute;
  inset: -6px;
  border: 1px solid color-mix(in srgb, var(--dsw-alias-state-error-primary) 55%, transparent);
  border-radius: 999px;
  pointer-events: none;
  transition: opacity 90ms linear, transform 90ms linear;
}

.assistant-talk-key:not(.is-active) .assistant-mic-ring {
  display: none;
}

.assistant-talk-dot {
  width: 7px;
  height: 7px;
  border-radius: 999px;
  background: var(--dsw-alias-label-tertiary);
}

.assistant-talk-key.is-active .assistant-talk-dot {
  background: var(--dsw-alias-state-error-primary, var(--dsw-alias-state-business-primary));
}

.assistant-talk-hint {
  margin: 0;
  color: var(--dsw-alias-label-tertiary);
  font-size: 11px;
  line-height: 1.4;
  text-align: center;
}

.assistant-talk-hint.is-busy {
  color: var(--dsw-alias-label-secondary);
}

.assistant-talk-error {
  margin: 0;
  max-width: min(520px, 70vw);
  color: var(--dsw-alias-state-error-primary, var(--dsw-alias-label-secondary));
  font-size: 11px;
  line-height: 1.5;
  text-align: center;
}

/* ---------- 角色设定 ---------- */

.assistant-text-input {
  box-sizing: border-box;
  width: 100%;
  height: 34px;
  padding: 0 11px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 9px;
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 13px;
}

.assistant-text-input:focus-visible {
  border-color: var(--dsw-alias-state-business-primary);
  outline: none;
}

.assistant-persona-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.assistant-persona-card {
  display: flex;
  align-items: flex-start;
  gap: 14px;
  padding: 14px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 14px;
  background: var(--dsw-alias-bg-layer-1);
}

.assistant-persona-avatar {
  display: grid;
  place-items: center;
  width: 44px;
  height: 44px;
  flex: none;
  border-radius: 12px;
  background: color-mix(in srgb, var(--dsw-alias-state-business-primary) 10%, transparent);
  color: var(--dsw-alias-state-business-primary);
  font-size: 17px;
  font-weight: 600;
  object-fit: cover;
  overflow: hidden;
}

.assistant-persona-avatar.is-initial {
  user-select: none;
}

.assistant-persona-copy {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
  flex: 1;
}

.assistant-persona-title {
  display: flex;
  align-items: baseline;
  gap: 8px;
  min-width: 0;
  font-size: 13px;
  line-height: 1.4;
}

.assistant-persona-self {
  color: var(--dsw-alias-label-tertiary);
  font-size: 11px;
}

.assistant-persona-role {
  margin: 0;
  overflow: hidden;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  line-height: 1.5;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.assistant-persona-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 14px;
  color: var(--dsw-alias-label-tertiary);
  font-size: 11px;
  line-height: 1.5;
}

.assistant-persona-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: none;
}

div.assistant-persona-modal {
  width: min(620px, calc(100vw - 32px));
}

.assistant-persona-editor {
  display: flex;
  flex-direction: column;
  gap: 16px;
  max-height: min(620px, calc(100vh - 250px));
  padding-right: 4px;
  overflow-y: auto;
}

.assistant-persona-identity {
  display: flex;
  align-items: center;
  gap: 14px;
}

.assistant-persona-identity-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}

.assistant-persona-file {
  display: none;
}

.assistant-modal-note {
  margin: 0;
  color: var(--dsw-alias-label-secondary);
  font-size: 13px;
  line-height: 1.6;
}

@media (max-width: 720px) {
  .assistant-talk {
    bottom: 116px;
  }

  .assistant-persona-card {
    flex-wrap: wrap;
  }

  .assistant-persona-actions {
    width: 100%;
    justify-content: flex-end;
  }
}

.assistant-permissions-block {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 18px 20px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 14px;
  background: var(--dsw-alias-bg-layer-2);
}

.assistant-permissions-block + .assistant-permissions-block {
  margin-top: 16px;
}

.assistant-permissions-summary {
  display: flex;
  flex-wrap: wrap;
  gap: 16px;
}

.assistant-permissions-chip {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.assistant-permissions-chip-label {
  color: var(--dsw-alias-label-tertiary);
  font-size: 12px;
}

.assistant-permissions-heading {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.assistant-permissions-title {
  margin: 0;
  color: var(--dsw-alias-label-primary);
  font-size: 12px;
  font-weight: 600;
  letter-spacing: 0.04em;
}

.assistant-permissions-description {
  margin: 0;
  color: var(--dsw-alias-label-tertiary);
  font-size: 12px;
  line-height: 1.6;
}

.assistant-permissions-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin: 4px 0 0;
  padding: 0;
  list-style: none;
}

.assistant-permissions-row {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  padding: 10px 0;
  border-top: 1px solid var(--dsw-alias-border-l1);
}

.assistant-permissions-row:first-child {
  border-top: 0;
}

.assistant-permissions-row-main {
  display: flex;
  align-items: flex-start;
  gap: 12px;
  min-width: 0;
}

.assistant-permissions-row-copy {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.assistant-permissions-row-label {
  color: var(--dsw-alias-label-primary);
  font-size: 13px;
  line-height: 1.5;
}

.assistant-permissions-tools {
  flex: none;
  max-width: 46%;
  overflow: hidden;
  color: var(--dsw-alias-label-tertiary);
  font-family: var(--dsw-alias-font-mono, ui-monospace, SFMono-Regular, Menlo, monospace);
  font-size: 11px;
  line-height: 1.6;
  text-align: right;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.assistant-permissions-updated {
  margin: 16px 0 0;
  color: var(--dsw-alias-label-tertiary);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}

@media (max-width: 720px) {
  .assistant-permissions-row {
    flex-direction: column;
    gap: 6px;
  }

  .assistant-permissions-tools {
    max-width: 100%;
    text-align: left;
  }
}

@media (prefers-reduced-motion: reduce) {
  .assistant-voice-trigger,
  .assistant-voice-chevron,
  .assistant-settings-tab,
  .assistant-voice-row {
    transition: none;
  }
}
`
