// Sidebar webview stylesheet, extracted from connectorPanel.ts (no behaviour change).
export const CONNECTOR_PANEL_CSS = `
    :root {
      --font-family: var(--vscode-font-family, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif);
      --font-size: var(--vscode-font-size, 13px);
      --editor-font: var(--vscode-editor-font-family, Menlo, Monaco, "Courier New", monospace);
    }
    *, *::before, *::after {
      box-sizing: border-box;
    }
    body {
      font-family: var(--font-family);
      font-size: var(--font-size);
      color: var(--vscode-foreground);
      background-color: var(--vscode-editor-background);
      margin: 0;
      padding: 32px 20px;
      display: flex;
      justify-content: center;
      line-height: 1.5;
    }
    .wrapper {
      width: 100%;
      max-width: 480px;
    }
    .header-row {
      display: flex;
      align-items: center;
      gap: 10px;
      margin-bottom: 6px;
      flex-wrap: wrap;
    }
    .header-row.with-status {
      margin-bottom: 16px;
      justify-content: space-between;
    }
    .brand-title {
      display: flex;
      align-items: center;
      gap: 8px;
    }
    .brand-logo {
      width: 22px;
      height: 22px;
      flex-shrink: 0;
      display: block;
      object-fit: contain;
      border-radius: 8px;
    }
    .brand-logo-lg {
      width: 72px;
      height: 72px;
      display: block;
      object-fit: contain;
      border-radius: 16px;
    }
    .logo-wrap-lg {
      position: relative;
      display: inline-block;
      margin-bottom: 16px;
    }
    .logo-live-dot {
      position: absolute;
      top: 4px;
      right: 4px;
      width: 10px;
      height: 10px;
      border-radius: 50%;
      background-color: #22c55e;
      box-shadow: 0 0 0 2px var(--vscode-editor-background, #1e1e1e);
    }
    /* Welcome */
    .welcome-screen {
      text-align: center;
      padding-top: 8px;
      display: flex;
      flex-direction: column;
      align-items: center;
      width: 100%;
    }
    .welcome-hero {
      display: flex;
      flex-direction: column;
      align-items: center;
      width: 100%;
      margin-bottom: 4px;
    }
    .welcome-title {
      font-size: 1.75rem;
      font-weight: 700;
      margin: 0 0 16px 0;
      letter-spacing: -0.02em;
      display: block;
      width: 100%;
      text-align: center;
    }
    .welcome-lead {
      font-size: 15px;
      line-height: 1.45;
      color: var(--vscode-foreground);
      margin: 0 0 10px 0;
      max-width: 360px;
      margin-left: auto;
      margin-right: auto;
    }
    .welcome-sub {
      font-size: 12px;
      line-height: 1.5;
      color: var(--vscode-descriptionForeground);
      margin: 0 0 28px 0;
      max-width: 340px;
      margin-left: auto;
      margin-right: auto;
    }
    .text-accent {
      color: var(--vscode-textLink-foreground, #3794ff);
      font-weight: 600;
    }
    .feature-list {
      display: flex;
      flex-direction: column;
      gap: 10px;
      margin-bottom: 28px;
      text-align: left;
      width: 100%;
    }
    .feature-card {
      display: flex;
      align-items: flex-start;
      gap: 14px;
      padding: 16px;
      border-radius: 10px;
      background-color: var(--vscode-sideBar-background, rgba(128, 128, 128, 0.12));
      border: 1px solid var(--vscode-widget-border, rgba(128, 128, 128, 0.2));
    }
    .feature-icon {
      flex-shrink: 0;
      width: 28px;
      height: 28px;
      color: var(--vscode-textLink-foreground, #3794ff);
    }
    .feature-icon svg {
      width: 28px;
      height: 28px;
      display: block;
    }
    .feature-title {
      font-size: 13px;
      font-weight: 600;
      margin-bottom: 4px;
      color: var(--vscode-foreground);
    }
    .feature-desc {
      font-size: 12px;
      line-height: 1.45;
      color: var(--vscode-descriptionForeground);
      margin: 0;
    }
    .welcome-footnote {
      margin: 20px 0 0 0;
      font-size: 11px;
      color: var(--vscode-descriptionForeground);
      opacity: 0.75;
    }
    .btn-block {
      width: 100%;
    }
    .btn-get-started {
      padding: 10px 16px;
      font-size: 13px;
      font-weight: 600;
    }
    .dashboard-divider {
      border: none;
      border-top: 1px solid var(--vscode-widget-border, rgba(128, 128, 128, 0.2));
      margin: 0 0 14px 0;
    }
    .brand-title h1 {
      font-size: 1.3rem;
      font-weight: 600;
      margin: 0;
      color: var(--vscode-foreground);
      display: flex;
      align-items: center;
      line-height: 1.2;
    }
    .tagline {
      font-size: 13px;
      color: var(--vscode-descriptionForeground);
      margin: 0 0 20px 0;
    }
    .text-block {
      color: var(--vscode-descriptionForeground);
      margin-bottom: 24px;
      font-size: 13px;
    }
    .section-title {
      font-size: 12px;
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.5px;
      color: var(--vscode-descriptionForeground);
      margin: 0 0 10px 0;
    }
    /* Option Cards */
    .option-group {
      display: flex;
      flex-direction: column;
      gap: 10px;
      margin-bottom: 20px;
    }
    .option-card {
      border: 1px solid var(--vscode-widget-border, var(--vscode-editorGroup-border, rgba(128,128,128,0.25)));
      border-radius: 4px;
      padding: 12px 14px;
      cursor: pointer;
      display: flex;
      align-items: flex-start;
      gap: 12px;
      background-color: transparent;
      user-select: none;
      transition: border-color 0.1s ease, background-color 0.1s ease;
    }
    .option-card:hover {
      border-color: var(--vscode-focusBorder);
    }
    .option-card:focus-visible {
      outline: 1px solid var(--vscode-focusBorder);
      outline-offset: 1px;
    }
    .option-card.selected {
      border-color: var(--vscode-focusBorder);
      background-color: var(--vscode-list-activeSelectionBackground, rgba(128,128,128,0.08));
    }
    .option-card-nested {
      padding: 10px 12px;
    }
    .radio-circle {
      width: 16px;
      height: 16px;
      border-radius: 50%;
      border: 1.5px solid var(--vscode-descriptionForeground);
      margin-top: 2px;
      flex-shrink: 0;
      display: flex;
      align-items: center;
      justify-content: center;
    }
    .option-card.selected .radio-circle {
      border-color: var(--vscode-focusBorder);
    }
    .option-card.selected .radio-circle::after {
      content: "";
      width: 8px;
      height: 8px;
      border-radius: 50%;
      background-color: var(--vscode-focusBorder);
    }
    .option-content {
      flex: 1;
    }
    .option-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      margin-bottom: 2px;
    }
    .option-title {
      font-weight: 600;
      font-size: 13px;
      color: var(--vscode-foreground);
    }
    .option-desc {
      font-size: 12px;
      color: var(--vscode-descriptionForeground);
      margin: 0;
    }
    .badge-recommended {
      font-size: 10px;
      font-weight: 600;
      padding: 1px 6px;
      border-radius: 3px;
      background-color: var(--vscode-badge-background, rgba(128,128,128,0.2));
      color: var(--vscode-badge-foreground, var(--vscode-foreground));
      text-transform: uppercase;
      letter-spacing: 0.3px;
    }
    /* ngrok form */
    .ngrok-fields {
      border: 1px solid var(--vscode-widget-border, rgba(128,128,128,0.2));
      border-radius: 4px;
      padding: 14px;
      margin: -6px 0 20px 0;
      background-color: var(--vscode-editor-background);
    }
    .form-group {
      margin-bottom: 12px;
    }
    .form-group:last-child {
      margin-bottom: 0;
    }
    label {
      display: block;
      font-size: 12px;
      font-weight: 500;
      margin-bottom: 4px;
      color: var(--vscode-foreground);
    }
    input[type="text"], input[type="password"] {
      width: 100%;
      padding: 6px 8px;
      font-family: var(--font-family);
      font-size: 12px;
      border: 1px solid var(--vscode-input-border, rgba(128,128,128,0.3));
      background-color: var(--vscode-input-background);
      color: var(--vscode-input-foreground);
      border-radius: 2px;
    }
    input::placeholder {
      color: var(--vscode-input-placeholderForeground);
    }
    input:focus-visible {
      outline: 1px solid var(--vscode-focusBorder);
      border-color: var(--vscode-focusBorder);
    }
    .helper-text {
      font-size: 11px;
      color: var(--vscode-descriptionForeground);
      margin-top: 6px;
      margin-bottom: 0;
    }
    .label-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      margin-bottom: 4px;
    }
    .label-row label {
      margin-bottom: 0;
    }
    .saved-badge {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      font-size: 11px;
      color: #4ade80;
      font-family: var(--vscode-editor-font-family, monospace);
    }
    .link-btn {
      background: transparent;
      border: none;
      padding: 0;
      width: auto;
      font-size: 11px;
      color: var(--vscode-textLink-foreground, #60a5fa);
      cursor: pointer;
      text-decoration: underline;
    }
    .guide-box {
      margin-top: 10px;
      padding: 10px 12px;
      border-radius: 6px;
      border: 1px solid var(--vscode-widget-border, rgba(128,128,128,0.22));
      background-color: var(--vscode-textBlockQuote-background, rgba(128,128,128,0.08));
      font-size: 11.5px;
      line-height: 1.5;
      color: var(--vscode-descriptionForeground);
    }
    .guide-title {
      font-size: 11.5px;
      font-weight: 600;
      color: var(--vscode-foreground);
      margin-bottom: 6px;
    }
    .guide-steps {
      margin: 0;
      padding-left: 16px;
    }
    .guide-steps li {
      margin-bottom: 4px;
    }
    .guide-steps li:last-child {
      margin-bottom: 0;
    }
    /* Status view */
    .status-pill {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 6px;
      font-size: 11px;
      font-weight: 600;
      line-height: 1;
      padding: 4px 10px 4px 8px;
      min-height: 24px;
      border-radius: 9999px;
      background-color: var(--vscode-badge-background, rgba(128,128,128,0.15));
      color: var(--vscode-badge-foreground, var(--vscode-foreground));
      user-select: none;
      box-sizing: border-box;
      vertical-align: middle;
      flex-shrink: 0;
      border: 1px solid transparent;
    }
    .status-pill--running {
      background-color: rgba(34, 197, 94, 0.12);
      border-color: rgba(34, 197, 94, 0.35);
      color: #4ade80;
    }
    .status-pill--stopped {
      background-color: rgba(128, 128, 128, 0.12);
      border-color: rgba(128, 128, 128, 0.35);
      color: var(--vscode-foreground);
    }
    .status-pill--error {
      background-color: rgba(239, 68, 68, 0.12);
      border-color: rgba(239, 68, 68, 0.35);
      color: #f87171;
    }
    .status-dot {
      width: 7px;
      height: 7px;
      border-radius: 50%;
      flex-shrink: 0;
      display: block;
      margin: 0;
      padding: 0;
      /* Base fill; state classes override (theme vars are often white in webviews) */
      background-color: #6b7280;
    }
    .status-dot.running {
      background-color: #22c55e;
      box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.12), 0 0 5px rgba(34, 197, 94, 0.55);
    }
    .status-dot.stopped {
      background-color: #ef4444;
      box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.12), 0 0 4px rgba(239, 68, 68, 0.45);
    }
    .status-dot.connecting {
      background-color: #eab308;
      box-shadow: 0 0 4px rgba(234, 179, 8, 0.45);
    }
    .status-dot.error {
      background-color: #ef4444;
      box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.12), 0 0 4px rgba(239, 68, 68, 0.45);
    }
    .status-text {
      display: inline-block;
      line-height: 1;
      margin: 0;
      padding: 0;
      letter-spacing: 0.2px;
    }
    .info-list {
      margin-bottom: 20px;
    }
    .info-item {
      display: flex;
      justify-content: space-between;
      align-items: baseline;
      padding: 6px 0;
      border-bottom: 1px solid var(--vscode-widget-border, rgba(128,128,128,0.1));
      font-size: 13px;
    }
    .info-item:last-child {
      border-bottom: none;
    }
    .info-label {
      color: var(--vscode-descriptionForeground);
    }
    .info-value {
      font-weight: 500;
      color: var(--vscode-foreground);
    }
    .info-value.mono {
      font-family: var(--editor-font);
      font-size: 12px;
    }
    .endpoint-card {
      margin-bottom: 20px;
    }
    .endpoint-box {
      font-family: var(--editor-font);
      font-size: 12px;
      padding: 10px 12px;
      background-color: var(--vscode-input-background, rgba(0, 0, 0, 0.25));
      border: 1px solid var(--vscode-widget-border, rgba(128,128,128,0.25));
      border-radius: 6px;
      word-break: break-all;
      user-select: all;
      margin: 6px 0 12px 0;
      color: var(--vscode-foreground);
    }
    .endpoint-box.muted {
      color: var(--vscode-descriptionForeground);
    }
    .btn-stack {
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    .btn-stack button {
      width: 100%;
      padding: 9px 14px;
      font-size: 13px;
    }
    .btn-grid-2x2 {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 8px;
    }
    .btn-grid-2x2 button {
      width: 100%;
      min-height: 36px;
      padding: 7px 8px;
      font-size: 12px;
      line-height: 1.25;
      white-space: normal;
      text-align: center;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 4px;
    }
    .guide-box a {
      color: var(--vscode-textLink-foreground, #60a5fa);
      text-decoration: underline;
    }
    .btn-icon {
      opacity: 0.9;
      font-size: 14px;
    }
    .control-grid {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 8px;
      margin-top: 20px;
      padding-top: 16px;
      border-top: 1px solid var(--vscode-widget-border, rgba(128, 128, 128, 0.2));
    }
    .control-grid button {
      width: 100%;
      padding: 8px 10px;
      font-size: 12px;
    }
    .control-row-three {
      display: grid;
      grid-template-columns: 1fr 1fr 1fr;
      gap: 8px;
      margin-top: 20px;
      padding-top: 16px;
      border-top: 1px solid var(--vscode-widget-border, rgba(128, 128, 128, 0.2));
    }
    .control-row-three button {
      width: 100%;
      padding: 8px 6px;
      font-size: 11px;
    }
    /* Buttons */
    .button-row {
      display: flex;
      gap: 8px;
      flex-wrap: wrap;
      margin-top: 16px;
    }
    button {
      padding: 6px 14px;
      font-family: inherit;
      font-size: 12px;
      border-radius: 2px;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 6px;
      border: 1px solid transparent;
      user-select: none;
      transition: background-color 0.1s ease;
    }
    button:focus-visible {
      outline: 1px solid var(--vscode-focusBorder);
      outline-offset: 1px;
    }
    button.primary {
      background-color: var(--vscode-button-background);
      color: var(--vscode-button-foreground);
    }
    button.primary:hover {
      background-color: var(--vscode-button-hoverBackground);
    }
    button.secondary {
      background-color: var(--vscode-button-secondaryBackground);
      color: var(--vscode-button-secondaryForeground);
    }
    button.secondary:hover {
      background-color: var(--vscode-button-secondaryHoverBackground);
    }
    /* Alerts */
    .alert {
      border-radius: 4px;
      padding: 10px 12px;
      margin-bottom: 16px;
      font-size: 12px;
      line-height: 1.4;
    }
    .alert-error {
      background-color: var(--vscode-inputValidation-errorBackground, rgba(241, 76, 76, 0.15));
      border: 1px solid var(--vscode-inputValidation-errorBorder, #f14c4c);
      color: var(--vscode-errorForeground, #f14c4c);
    }
    .alert-warn {
      background-color: var(--vscode-inputValidation-warningBackground, rgba(204, 167, 0, 0.15));
      border: 1px solid var(--vscode-inputValidation-warningBorder, #cca700);
      color: var(--vscode-editorWarning-foreground, #cca700);
    }
    .alert-turbo {
      background-color: rgba(34, 197, 94, 0.12);
      border: 1px solid rgba(34, 197, 94, 0.45);
      color: var(--vscode-foreground);
    }
    .turbo-pill-on {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      padding: 2px 8px;
      border-radius: 999px;
      font-size: 11px;
      font-weight: 600;
      background-color: rgba(34, 197, 94, 0.16);
      color: #4ade80;
      border: 1px solid rgba(34, 197, 94, 0.4);
    }
    .turbo-pill-off {
      font-size: 12px;
      color: var(--vscode-descriptionForeground);
    }
    .sr-only {
      position: absolute;
      width: 1px;
      height: 1px;
      overflow: hidden;
      clip: rect(0, 0, 0, 0);
      white-space: nowrap;
      border: 0;
    }
    button:focus-visible, input:focus-visible, select:focus-visible, summary:focus-visible {
      outline: 2px solid var(--vscode-focusBorder);
      outline-offset: 2px;
    }
    .perm-level-radio {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      margin-right: 8px;
      cursor: pointer;
    }
    .perm-always-asks {
      display: inline-block;
      font-size: 11px;
      font-weight: 600;
      margin-right: 8px;
      color: var(--vscode-editorWarning-foreground, #cca700);
    }
    .alert-actions {
      display: flex;
      gap: 8px;
      margin-top: 8px;
    }
    .nav-actions {
      display: flex;
      justify-content: space-between;
      align-items: center;
      margin-top: 24px;
    }
    .perm-screen { padding-bottom: 16px; }
    .perm-header-row { margin-bottom: 12px; }
    .perm-back { font-size: 0.9em; }
    .perm-title { font-size: 1.15em; font-weight: 600; margin: 0 0 4px; }
    .perm-subtitle { font-size: 0.88em; opacity: 0.75; margin: 0 0 10px; font-weight: 500; }
    .perm-lead { opacity: 0.85; margin: 0 0 12px; font-size: 0.92em; line-height: 1.45; }
    .perm-toolbar { margin-bottom: 12px; }
    .perm-category-title {
      font-size: 0.72em;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      opacity: 0.7;
      margin: 16px 0 8px;
      font-weight: 600;
    }
    .perm-tool {
      border: 1px solid var(--border-color);
      border-radius: var(--radius-md);
      padding: 10px;
      margin-bottom: 8px;
      background: var(--vscode-editor-background);
    }
    .perm-tool-name { font-weight: 600; font-size: 0.95em; }
    .perm-tool-id {
      font-family: var(--vscode-editor-font-family);
      font-size: 0.78em;
      opacity: 0.65;
      display: block;
    }
    .perm-tool-desc { font-size: 0.82em; opacity: 0.8; margin: 4px 0 8px; }
    .perm-levels { display: flex; flex-wrap: wrap; gap: 6px; }
    .perm-level-btn {
      flex: 1 1 30%;
      min-width: 0;
      font-size: 0.72em;
      padding: 6px 4px;
      border-radius: 4px;
      border: 1px solid var(--vscode-widget-border, rgba(128, 128, 128, 0.45));
      background: var(--vscode-button-secondaryBackground, rgba(128, 128, 128, 0.12));
      color: var(--vscode-button-secondaryForeground, var(--vscode-foreground));
      cursor: pointer;
      font-weight: 400;
    }
    .perm-level-btn.active {
      background-color: var(--vscode-button-background, #0078d4);
      color: var(--vscode-button-foreground, #ffffff);
      border-color: var(--vscode-focusBorder, #0078d4);
      box-shadow: 0 0 0 1px var(--vscode-focusBorder, #0078d4);
      font-weight: 600;
    }
    .perm-level-btn:hover:not(.active) {
      background: var(--vscode-list-hoverBackground);
    }
    /* Tabbed Running Dashboard */
    .sticky-top {
      position: sticky;
      top: 0;
      z-index: 20;
      background: var(--vscode-sideBar-background, var(--vscode-editor-background));
      padding: 4px 0 8px 0;
      margin-bottom: 10px;
      border-bottom: 1px solid var(--vscode-widget-border, rgba(128, 128, 128, 0.22));
    }
    .header-actions {
      display: flex;
      align-items: center;
      gap: 6px;
    }
    .icon-btn {
      width: auto;
      padding: 4px 8px;
      font-size: 11px;
      line-height: 1.2;
      border-radius: 4px;
      background: var(--vscode-button-secondaryBackground, rgba(128, 128, 128, 0.16));
      color: var(--vscode-button-secondaryForeground, var(--vscode-foreground));
      border: 1px solid var(--vscode-widget-border, rgba(128, 128, 128, 0.25));
      cursor: pointer;
    }
    .icon-btn:hover:not(:disabled) {
      background: var(--vscode-button-secondaryHoverBackground, rgba(128, 128, 128, 0.26));
    }
    .tab-bar {
      display: grid;
      grid-template-columns: repeat(3, 1fr);
      gap: 4px;
      margin-top: 8px;
      padding: 3px;
      border-radius: 6px;
      background: var(--vscode-input-background, rgba(128, 128, 128, 0.12));
      border: 1px solid var(--vscode-widget-border, rgba(128, 128, 128, 0.2));
    }
    .tab-btn {
      width: 100%;
      padding: 5px 6px;
      font-size: 11.5px;
      font-weight: 500;
      border: none;
      border-radius: 4px;
      background: transparent;
      color: var(--vscode-descriptionForeground);
      cursor: pointer;
      display: flex;
      align-items: center;
      justify-content: center;
      gap: 5px;
    }
    .tab-btn:hover {
      color: var(--vscode-foreground);
      background: var(--vscode-list-hoverBackground, rgba(128, 128, 128, 0.12));
    }
    .tab-btn.active {
      background: var(--vscode-button-background, #0078d4);
      color: var(--vscode-button-foreground, #ffffff);
      font-weight: 600;
    }
    .tab-badge {
      font-size: 10px;
      padding: 0 5px;
      border-radius: 999px;
      background: rgba(255, 255, 255, 0.2);
      color: inherit;
    }
    .tab-badge--warn {
      background: #f59e0b;
      color: #111827;
      font-weight: 700;
    }
    .tab-panel {
      display: none;
    }
    .tab-panel.active {
      display: block;
    }
    .mode-bar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 8px 10px;
      margin-bottom: 10px;
      border-radius: 6px;
      border: 1px solid var(--vscode-widget-border, rgba(128, 128, 128, 0.22));
      background: var(--vscode-editor-background);
      font-size: 12px;
    }
    .client-select {
      width: 100%;
      padding: 6px 8px;
      font-size: 12px;
      border-radius: 4px;
      border: 1px solid var(--vscode-dropdown-border, var(--vscode-input-border, rgba(128, 128, 128, 0.35)));
      background: var(--vscode-dropdown-background, var(--vscode-input-background));
      color: var(--vscode-dropdown-foreground, var(--vscode-input-foreground));
      margin-bottom: 8px;
    }
    .client-pane {
      display: none;
    }
    .client-pane.active {
      display: block;
    }
    .compact-details {
      border: 1px solid var(--vscode-widget-border, rgba(128, 128, 128, 0.22));
      border-radius: 6px;
      padding: 8px 10px;
      margin-bottom: 10px;
      background: var(--vscode-editor-background);
    }
    .compact-details summary {
      cursor: pointer;
      font-size: 12px;
      font-weight: 600;
      color: var(--vscode-foreground);
    }
    @media (min-width: 720px) {
      .wrapper {
        max-width: 920px;
      }
    }
`;
