globalThis.PPD_STYLES = `
:host {
  all: initial;
}

[hidden] {
  display: none !important;
}

.ppd-root {
  --ppd-bg: #ffffff;
  --ppd-bg-elevated: #ffffff;
  --ppd-bg-soft: #f5f8ff;
  --ppd-bg-hover: rgba(47, 107, 255, 0.08);
  --ppd-bg-selected: rgba(47, 107, 255, 0.11);
  --ppd-text: #0f172a;
  --ppd-text-soft: #334155;
  --ppd-muted: #64748b;
  --ppd-border: rgba(15, 23, 42, 0.10);
  --ppd-border-strong: rgba(15, 23, 42, 0.16);
  --ppd-primary: #2f6bff;
  --ppd-primary-2: #6b8cff;
  --ppd-primary-soft: rgba(47, 107, 255, 0.12);
  --ppd-success: #16a34a;
  --ppd-success-soft: rgba(22, 163, 74, 0.12);
  --ppd-warning: #d97706;
  --ppd-warning-soft: rgba(245, 158, 11, 0.14);
  --ppd-danger: #dc2626;
  --ppd-danger-soft: rgba(220, 38, 38, 0.10);
  --ppd-shadow: 0 24px 70px rgba(15, 23, 42, 0.22), 0 4px 16px rgba(15, 23, 42, 0.12);
  --ppd-shadow-soft: 0 8px 24px rgba(15, 23, 42, 0.12);
  color: var(--ppd-text);
  color-scheme: light;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "Noto Sans TC", "Microsoft JhengHei", "PingFang TC", sans-serif;
  font-size: 14px;
  line-height: 1.45;
  -webkit-font-smoothing: antialiased;
}

.ppd-root[data-theme="dark"] {
  --ppd-bg: #0f172a;
  --ppd-bg-elevated: #111c33;
  --ppd-bg-soft: #17233d;
  --ppd-bg-hover: rgba(107, 140, 255, 0.12);
  --ppd-bg-selected: rgba(107, 140, 255, 0.18);
  --ppd-text: #f8fafc;
  --ppd-text-soft: #dbe4f4;
  --ppd-muted: #94a3b8;
  --ppd-border: rgba(148, 163, 184, 0.18);
  --ppd-border-strong: rgba(148, 163, 184, 0.28);
  --ppd-primary: #6b8cff;
  --ppd-primary-2: #8ba6ff;
  --ppd-primary-soft: rgba(107, 140, 255, 0.18);
  --ppd-success: #4ade80;
  --ppd-success-soft: rgba(74, 222, 128, 0.14);
  --ppd-warning: #fbbf24;
  --ppd-warning-soft: rgba(251, 191, 36, 0.14);
  --ppd-danger: #f87171;
  --ppd-danger-soft: rgba(248, 113, 113, 0.14);
  --ppd-shadow: 0 28px 80px rgba(0, 0, 0, 0.50), 0 4px 18px rgba(0, 0, 0, 0.35);
  --ppd-shadow-soft: 0 10px 28px rgba(0, 0, 0, 0.35);
  color-scheme: dark;
}

.ppd-root *,
.ppd-root *::before,
.ppd-root *::after {
  box-sizing: border-box;
}

.ppd-root button,
.ppd-root input,
.ppd-root select {
  font: inherit;
}

.ppd-root button:focus-visible,
.ppd-root input:focus-visible,
.ppd-root select:focus-visible {
  outline: 2px solid var(--ppd-primary);
  outline-offset: 2px;
}

.ppd-fab {
  position: fixed;
  right: 24px;
  bottom: 24px;
  z-index: 2147483646;
  display: inline-flex;
  align-items: center;
  gap: 9px;
  height: 46px;
  padding: 0 18px;
  border: 0;
  border-radius: 999px;
  background: linear-gradient(135deg, #2f6bff 0%, #6b8cff 100%);
  color: #ffffff;
  box-shadow: 0 12px 32px rgba(47, 107, 255, 0.38), 0 3px 10px rgba(15, 23, 42, 0.18);
  cursor: pointer;
  font-size: 14px;
  font-weight: 700;
  letter-spacing: 0.01em;
  transition: transform 0.16s ease, box-shadow 0.16s ease, filter 0.16s ease;
}

.ppd-fab:hover {
  transform: translateY(-1px);
  box-shadow: 0 16px 38px rgba(47, 107, 255, 0.44), 0 4px 12px rgba(15, 23, 42, 0.20);
  filter: brightness(1.03);
}

.ppd-fab:active {
  transform: translateY(0) scale(0.98);
}

.ppd-fab-icon {
  display: inline-flex;
  width: 20px;
  height: 20px;
}

.ppd-fab-icon svg,
.ppd-logo svg,
.ppd-icon-btn svg,
.ppd-file-icon svg,
.ppd-empty-icon svg,
.ppd-btn svg {
  width: 100%;
  height: 100%;
  display: block;
}

.ppd-fab-badge {
  min-width: 20px;
  height: 20px;
  padding: 0 6px;
  border-radius: 999px;
  background: #ffffff;
  color: #1d4ed8;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 11px;
  font-weight: 800;
  line-height: 1;
}

.ppd-panel {
  position: fixed;
  right: 24px;
  bottom: 84px;
  z-index: 2147483647;
  width: 430px;
  max-width: calc(100vw - 32px);
  max-height: calc(100vh - 108px);
  display: flex;
  flex-direction: column;
  overflow: hidden;
  border: 1px solid var(--ppd-border);
  border-radius: 20px;
  background: var(--ppd-bg);
  color: var(--ppd-text);
  box-shadow: var(--ppd-shadow);
  animation: ppd-rise 0.18s ease-out;
}

@keyframes ppd-rise {
  from { opacity: 0; transform: translateY(8px) scale(0.985); }
  to { opacity: 1; transform: translateY(0) scale(1); }
}

.ppd-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 15px 16px 14px 18px;
  background:
    radial-gradient(circle at 92% 0%, rgba(255, 255, 255, 0.26), transparent 38%),
    linear-gradient(135deg, #2f6bff 0%, #6b8cff 100%);
  color: #ffffff;
}

.ppd-brand {
  display: flex;
  align-items: center;
  gap: 11px;
  min-width: 0;
}

.ppd-logo {
  width: 36px;
  height: 36px;
  flex: 0 0 36px;
  display: grid;
  place-items: center;
  padding: 8px;
  border-radius: 12px;
  background: rgba(255, 255, 255, 0.18);
  box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.22);
}

.ppd-title {
  margin: 0;
  font-size: 16px;
  font-weight: 800;
  line-height: 1.2;
  letter-spacing: 0.01em;
}

.ppd-subtitle {
  margin: 3px 0 0;
  max-width: 250px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 11.5px;
  color: rgba(255, 255, 255, 0.82);
}

.ppd-header-actions {
  display: flex;
  align-items: center;
  gap: 4px;
}

.ppd-icon-btn {
  width: 32px;
  height: 32px;
  padding: 7px;
  border: 0;
  border-radius: 10px;
  background: rgba(255, 255, 255, 0.12);
  color: #ffffff;
  cursor: pointer;
  transition: background 0.15s ease, transform 0.15s ease;
}

.ppd-icon-btn:hover {
  background: rgba(255, 255, 255, 0.22);
}

.ppd-icon-btn:active {
  transform: scale(0.95);
}

.ppd-body {
  display: flex;
  flex-direction: column;
  gap: 11px;
  padding: 14px 16px 15px;
  overflow-y: auto;
  overscroll-behavior: contain;
}

.ppd-alert {
  padding: 10px 12px;
  border: 1px solid transparent;
  border-radius: 12px;
  font-size: 12.5px;
  line-height: 1.5;
  word-break: break-word;
}

.ppd-alert[data-kind="info"] {
  background: var(--ppd-primary-soft);
  border-color: rgba(47, 107, 255, 0.18);
  color: var(--ppd-text-soft);
}

.ppd-alert[data-kind="success"] {
  background: var(--ppd-success-soft);
  border-color: rgba(22, 163, 74, 0.20);
  color: var(--ppd-success);
}

.ppd-alert[data-kind="error"] {
  background: var(--ppd-danger-soft);
  border-color: rgba(220, 38, 38, 0.20);
  color: var(--ppd-danger);
}

.ppd-alert[data-kind="warning"] {
  background: var(--ppd-warning-soft);
  border-color: rgba(217, 119, 6, 0.20);
  color: var(--ppd-warning);
}

.ppd-passcode {
  display: flex;
  flex-direction: column;
  gap: 7px;
  padding: 11px;
  border: 1px solid var(--ppd-border);
  border-radius: 12px;
  background: var(--ppd-bg-soft);
}

.ppd-passcode-label {
  font-size: 12.5px;
  font-weight: 700;
  color: var(--ppd-text-soft);
}

.ppd-passcode-row {
  display: flex;
  gap: 8px;
}

.ppd-input {
  width: 100%;
  height: 34px;
  padding: 0 10px;
  border: 1px solid var(--ppd-border-strong);
  border-radius: 10px;
  background: var(--ppd-bg-elevated);
  color: var(--ppd-text);
  font-size: 13px;
  transition: border-color 0.15s ease, box-shadow 0.15s ease;
}

.ppd-input::placeholder {
  color: var(--ppd-muted);
}

.ppd-input:focus {
  border-color: var(--ppd-primary);
  box-shadow: 0 0 0 3px var(--ppd-primary-soft);
  outline: none;
}

.ppd-toolbar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}

.ppd-check-all {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 0 2px;
  color: var(--ppd-text-soft);
  font-size: 12.5px;
  font-weight: 600;
  white-space: nowrap;
  cursor: pointer;
}

.ppd-root input[type="checkbox"] {
  width: 15px;
  height: 15px;
  margin: 0;
  accent-color: var(--ppd-primary);
  cursor: pointer;
}

.ppd-search {
  flex: 1 1 130px;
  min-width: 120px;
}

.ppd-search .ppd-input {
  height: 34px;
}

.ppd-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-height: 34px;
  padding: 0 12px;
  border: 1px solid var(--ppd-border);
  border-radius: 10px;
  background: var(--ppd-bg-soft);
  color: var(--ppd-text-soft);
  font-size: 12.5px;
  font-weight: 700;
  white-space: nowrap;
  cursor: pointer;
  transition: transform 0.14s ease, filter 0.14s ease, background 0.14s ease, border-color 0.14s ease;
}

.ppd-btn:hover:not(:disabled) {
  filter: brightness(0.985);
  border-color: var(--ppd-border-strong);
}

.ppd-btn:active:not(:disabled) {
  transform: scale(0.98);
}

.ppd-btn:disabled {
  opacity: 0.48;
  cursor: not-allowed;
}

.ppd-btn-primary {
  border-color: transparent;
  background: linear-gradient(135deg, var(--ppd-primary) 0%, var(--ppd-primary-2) 100%);
  color: #ffffff;
  box-shadow: 0 5px 14px rgba(47, 107, 255, 0.24);
}

.ppd-btn-primary:hover:not(:disabled) {
  filter: brightness(1.03);
  border-color: transparent;
}

.ppd-btn-ghost {
  background: transparent;
}

.ppd-btn-ghost:hover:not(:disabled) {
  background: var(--ppd-bg-hover);
}

.ppd-btn-danger {
  color: var(--ppd-danger);
}

.ppd-btn-danger:hover:not(:disabled) {
  background: var(--ppd-danger-soft);
  border-color: rgba(220, 38, 38, 0.24);
}

.ppd-summary {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 10px;
  padding: 0 2px;
  color: var(--ppd-muted);
  font-size: 12px;
}

.ppd-summary-main {
  color: var(--ppd-text-soft);
  font-weight: 700;
}

.ppd-summary-sub {
  white-space: nowrap;
}

.ppd-file-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
  max-height: 286px;
  min-height: 64px;
  padding: 4px;
  overflow-y: auto;
  border: 1px solid var(--ppd-border);
  border-radius: 13px;
  background: var(--ppd-bg-soft);
}

.ppd-file-list::-webkit-scrollbar,
.ppd-body::-webkit-scrollbar {
  width: 7px;
}

.ppd-file-list::-webkit-scrollbar-thumb,
.ppd-body::-webkit-scrollbar-thumb {
  border-radius: 999px;
  background: rgba(100, 116, 139, 0.34);
}

.ppd-row {
  display: grid;
  grid-template-columns: 18px 32px minmax(0, 1fr) auto;
  align-items: center;
  gap: 9px;
  min-height: 46px;
  padding: 6px 8px;
  border-radius: 9px;
  cursor: pointer;
  transition: background 0.12s ease;
}

.ppd-row:hover {
  background: var(--ppd-bg-hover);
}

.ppd-row.is-selected {
  background: var(--ppd-bg-selected);
}

.ppd-check {
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.ppd-file-icon {
  width: 32px;
  height: 32px;
  display: grid;
  place-items: center;
  padding: 7px;
  border-radius: 9px;
  background: var(--ppd-primary-soft);
  color: var(--ppd-primary);
}

.ppd-file-icon.is-folder {
  background: var(--ppd-warning-soft);
  color: var(--ppd-warning);
}

.ppd-file-main {
  min-width: 0;
}

.ppd-file-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--ppd-text);
  font-size: 13px;
  font-weight: 650;
}

.ppd-file-meta {
  margin-top: 2px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--ppd-muted);
  font-size: 11px;
}

.ppd-type-tag {
  padding: 2px 7px;
  border-radius: 999px;
  background: var(--ppd-bg-elevated);
  color: var(--ppd-muted);
  font-size: 10.5px;
  font-weight: 700;
  white-space: nowrap;
}

.ppd-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 5px;
  min-height: 118px;
  padding: 18px;
  border: 1px dashed var(--ppd-border-strong);
  border-radius: 13px;
  background: var(--ppd-bg-soft);
  text-align: center;
}

.ppd-empty-icon {
  width: 34px;
  height: 34px;
  padding: 8px;
  border-radius: 11px;
  background: var(--ppd-primary-soft);
  color: var(--ppd-primary);
}

.ppd-empty-title {
  color: var(--ppd-text-soft);
  font-size: 13px;
  font-weight: 700;
}

.ppd-empty-text {
  max-width: 310px;
  color: var(--ppd-muted);
  font-size: 12px;
  line-height: 1.55;
}

.ppd-queue {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 11px;
  border: 1px solid var(--ppd-border);
  border-radius: 13px;
  background: var(--ppd-bg-soft);
}

.ppd-queue-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

.ppd-queue-title {
  color: var(--ppd-text-soft);
  font-size: 12.5px;
  font-weight: 800;
}

.ppd-queue-counts {
  color: var(--ppd-muted);
  font-size: 11.5px;
  white-space: nowrap;
}

.ppd-progress {
  height: 7px;
  overflow: hidden;
  border-radius: 999px;
  background: rgba(100, 116, 139, 0.18);
}

.ppd-progress-bar {
  width: 0%;
  height: 100%;
  border-radius: inherit;
  background: linear-gradient(90deg, var(--ppd-primary) 0%, #22c55e 100%);
  transition: width 0.3s ease;
}

.ppd-queue-list {
  display: flex;
  flex-direction: column;
  gap: 3px;
  max-height: 138px;
  overflow-y: auto;
}

.ppd-queue-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 9px;
  padding: 5px 2px;
  font-size: 11.5px;
}

.ppd-queue-item-main {
  min-width: 0;
  flex: 1;
}

.ppd-queue-item-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--ppd-text-soft);
  font-weight: 600;
}

.ppd-queue-item-meta {
  margin-top: 1px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--ppd-muted);
  font-size: 10.5px;
}

.ppd-status-chip {
  flex: 0 0 auto;
  padding: 2px 7px;
  border-radius: 999px;
  background: var(--ppd-primary-soft);
  color: var(--ppd-primary);
  font-size: 10.5px;
  font-weight: 800;
}

.ppd-status-chip[data-status="complete"] {
  background: var(--ppd-success-soft);
  color: var(--ppd-success);
}

.ppd-status-chip[data-status="error"] {
  background: var(--ppd-danger-soft);
  color: var(--ppd-danger);
}

.ppd-status-chip[data-status="pending"] {
  background: var(--ppd-bg-elevated);
  color: var(--ppd-muted);
}

.ppd-status-chip[data-status="canceled"] {
  background: var(--ppd-bg-elevated);
  color: var(--ppd-muted);
  text-decoration: line-through;
}

.ppd-queue-item-actions {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex: 0 0 auto;
}

.ppd-queue-cancel {
  padding: 2px 7px;
  border: 1px solid var(--ppd-border);
  border-radius: 999px;
  background: transparent;
  color: var(--ppd-muted);
  font-size: 10.5px;
  font-weight: 700;
  line-height: 1.4;
  cursor: pointer;
  transition: background 0.14s ease, color 0.14s ease, border-color 0.14s ease;
}

.ppd-queue-cancel:hover:not(:disabled) {
  border-color: rgba(220, 38, 38, 0.30);
  background: var(--ppd-danger-soft);
  color: var(--ppd-danger);
}

.ppd-queue-cancel:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.ppd-queue-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.ppd-queue-actions .ppd-btn {
  min-height: 30px;
  padding: 0 10px;
  font-size: 11.5px;
}

.ppd-footer {
  display: flex;
  flex-direction: column;
  gap: 9px;
  padding-top: 10px;
  border-top: 1px solid var(--ppd-border);
  color: var(--ppd-muted);
  font-size: 11.5px;
}

.ppd-folder-setting {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.ppd-folder-label {
  color: var(--ppd-text-soft);
  font-size: 12px;
  font-weight: 700;
}

.ppd-folder-field {
  display: flex;
  align-items: center;
  height: 34px;
  overflow: hidden;
  border: 1px solid var(--ppd-border-strong);
  border-radius: 10px;
  background: var(--ppd-bg-elevated);
  transition: border-color 0.15s ease, box-shadow 0.15s ease;
}

.ppd-folder-field:focus-within {
  border-color: var(--ppd-primary);
  box-shadow: 0 0 0 3px var(--ppd-primary-soft);
}

.ppd-folder-prefix {
  flex: 0 0 auto;
  padding: 0 2px 0 10px;
  color: var(--ppd-muted);
  font-size: 12px;
  font-weight: 600;
  white-space: nowrap;
}

.ppd-root-folder-input {
  flex: 1 1 auto;
  width: auto;
  min-width: 0;
  height: 32px;
  padding: 0 10px 0 2px;
  border: 0;
  background: transparent;
  box-shadow: none;
}

.ppd-root-folder-input:focus {
  border-color: transparent;
  box-shadow: none;
}

.ppd-folder-hint {
  color: var(--ppd-muted);
  font-size: 10.5px;
  line-height: 1.4;
}

.ppd-engine-setting {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.ppd-select {
  width: 100%;
  height: 34px;
  padding: 0 8px;
  border: 1px solid var(--ppd-border-strong);
  border-radius: 10px;
  background: var(--ppd-bg-elevated);
  color: var(--ppd-text);
  font-size: 13px;
  cursor: pointer;
}

.ppd-select:focus {
  border-color: var(--ppd-primary);
  box-shadow: 0 0 0 3px var(--ppd-primary-soft);
  outline: none;
}

.ppd-concurrency-row {
  display: flex;
  align-items: center;
  gap: 8px;
}

.ppd-concurrency-input {
  flex: 0 0 76px;
  width: 76px;
  height: 34px;
  text-align: center;
}

.ppd-concurrency-hint {
  flex: 1 1 auto;
  min-width: 0;
}

.ppd-motrix {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 9px 10px;
  border: 1px solid var(--ppd-border);
  border-radius: 11px;
  background: var(--ppd-bg-soft);
}

.ppd-motrix-row {
  display: flex;
  gap: 7px;
}

.ppd-motrix-field {
  display: flex;
  flex-direction: column;
  gap: 3px;
  flex: 1 1 0;
  min-width: 0;
  color: var(--ppd-muted);
  font-size: 10.5px;
  font-weight: 600;
}

.ppd-motrix-field .ppd-input {
  height: 30px;
  font-size: 12px;
}

.ppd-motrix-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}

.ppd-motrix-actions .ppd-btn {
  min-height: 28px;
  padding: 0 10px;
  font-size: 11.5px;
}

.ppd-motrix-status {
  flex: 1 1 120px;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--ppd-muted);
  font-size: 11px;
}

.ppd-motrix-status[data-kind="ok"] {
  color: var(--ppd-success);
}

.ppd-motrix-status[data-kind="error"] {
  color: var(--ppd-danger);
}

.ppd-footer-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

.ppd-preserve-label {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: var(--ppd-text-soft);
  font-weight: 600;
  cursor: pointer;
}

.ppd-hint {
  white-space: nowrap;
}

.ppd-toast {
  position: fixed;
  right: 24px;
  bottom: 142px;
  z-index: 2147483647;
  max-width: min(360px, calc(100vw - 32px));
  padding: 10px 14px;
  border-radius: 11px;
  background: #0f172a;
  color: #ffffff;
  box-shadow: var(--ppd-shadow-soft);
  font-size: 12.5px;
  font-weight: 600;
  line-height: 1.45;
  opacity: 0;
  transform: translateY(6px);
  transition: opacity 0.18s ease, transform 0.18s ease;
  pointer-events: none;
}

.ppd-toast.is-visible {
  opacity: 1;
  transform: translateY(0);
}

.ppd-spinner {
  width: 14px;
  height: 14px;
  display: inline-block;
  border: 2px solid rgba(100, 116, 139, 0.25);
  border-top-color: var(--ppd-primary);
  border-radius: 50%;
  animation: ppd-spin 0.7s linear infinite;
  vertical-align: -2px;
}

@keyframes ppd-spin {
  to { transform: rotate(360deg); }
}

@media (max-width: 560px) {
  .ppd-fab {
    right: 16px;
    bottom: 16px;
    height: 44px;
    padding: 0 15px;
  }

  .ppd-panel {
    left: 10px;
    right: 10px;
    bottom: 70px;
    width: auto;
    max-width: none;
    max-height: calc(100vh - 88px);
    border-radius: 17px;
  }

  .ppd-toast {
    left: 16px;
    right: 16px;
    bottom: 126px;
    max-width: none;
  }

  .ppd-subtitle {
    max-width: 180px;
  }

  .ppd-footer-row {
    flex-wrap: wrap;
  }

  .ppd-toolbar {
    align-items: stretch;
  }

  .ppd-download-selected {
    flex: 1 1 100%;
  }
}

@media (prefers-reduced-motion: reduce) {
  .ppd-panel,
  .ppd-fab,
  .ppd-toast,
  .ppd-progress-bar {
    animation: none;
    transition: none;
  }
}
`;
