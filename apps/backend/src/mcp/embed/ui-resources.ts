import { createHash } from 'node:crypto';

import type { McpUiHostCapabilities } from '@modelcontextprotocol/ext-apps';
import { registerAppResource, RESOURCE_MIME_TYPE } from '@modelcontextprotocol/ext-apps/server';
import type { McpServer } from '@modelcontextprotocol/server';

import { env } from '../../env';
import { mcpAppsScriptUrl } from './mcp-apps-bundle';

export const STORY_APP_URI = 'ui://nao/app/story.html';
export const CHART_APP_URI = 'ui://nao/app/chart.html';
export const MAP_APP_URI = 'ui://nao/app/map.html';

/** The app-only tool the shell calls for a preview too large to ride in the tool result. */
export const APP_PREVIEW_TOOL_NAME = 'get_app_preview';

export function registerNaoMcpApps(server: McpServer, connectorUrl: string): void {
	registerAppResource(
		server,
		'Nao Story App',
		STORY_APP_URI,
		{ title: 'Nao Story App', _meta: { ui: buildListingUiMeta() } },
		async () => ({
			contents: [
				{
					uri: STORY_APP_URI,
					mimeType: RESOURCE_MIME_TYPE,
					text: buildAppShellHtml('Nao Story'),
					_meta: { ui: buildContentUiMeta(server, connectorUrl) },
				},
			],
		}),
	);

	registerAppResource(
		server,
		'Nao Chart App',
		CHART_APP_URI,
		{ title: 'Nao Chart App', _meta: { ui: buildListingUiMeta() } },
		async () => ({
			contents: [
				{
					uri: CHART_APP_URI,
					mimeType: RESOURCE_MIME_TYPE,
					text: buildAppShellHtml('Nao Chart'),
					_meta: { ui: buildContentUiMeta(server, connectorUrl) },
				},
			],
		}),
	);

	registerAppResource(
		server,
		'Nao Map App',
		MAP_APP_URI,
		{ title: 'Nao Map App', _meta: { ui: buildListingUiMeta() } },
		async () => ({
			contents: [
				{
					uri: MAP_APP_URI,
					mimeType: RESOURCE_MIME_TYPE,
					text: buildAppShellHtml('Nao Map'),
					_meta: { ui: buildContentUiMeta(server, connectorUrl) },
				},
			],
		}),
	);
}

export function uiToolMeta(resourceUri: string): Record<string, unknown> {
	return {
		ui: { resourceUri },
	};
}

function buildListingUiMeta(): Record<string, unknown> {
	const naoOrigin = new URL(env.BETTER_AUTH_URL).origin;
	return {
		csp: buildCsp(naoOrigin),
		permissions: { clipboardWrite: {} },
	};
}

function buildContentUiMeta(server: McpServer, connectorUrl: string): Record<string, unknown> {
	const naoOrigin = new URL(env.BETTER_AUTH_URL).origin;
	const meta: Record<string, unknown> = {
		csp: buildCsp(naoOrigin),
		permissions: { clipboardWrite: {} },
	};
	const domain = resolveSandboxDomain(server, naoOrigin, connectorUrl);
	if (domain) {
		meta.domain = domain;
	}
	return meta;
}

function buildCsp(origin: string) {
	return {
		connectDomains: [origin],
		frameDomains: [origin],
		resourceDomains: [origin],
	};
}

function resolveSandboxDomain(server: McpServer, naoOrigin: string, connectorUrl: string): string | null {
	const clientName = readClientName(server);
	if (!clientName) {
		return null;
	}
	if (clientName.includes('claude')) {
		return computeClaudeSandboxDomain(connectorUrl);
	}
	if (clientName.includes('chatgpt') || clientName.includes('openai')) {
		return naoOrigin;
	}
	return null;
}

function readClientName(server: McpServer): string | null {
	try {
		const info = server.server.getClientVersion();
		return info?.name ? info.name.toLowerCase() : null;
	} catch {
		return null;
	}
}

function computeClaudeSandboxDomain(mcpServerUrl: string): string {
	const hash = createHash('sha256').update(mcpServerUrl).digest('hex').slice(0, 32);
	return `${hash}.claudemcpcontent.com`;
}

function buildAppShellHtml(documentTitle: string): string {
	const mcpAppsUrl = mcpAppsScriptUrl(env.BETTER_AUTH_URL);
	return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>${escapeHtmlText(documentTitle)}</title>
<style>
html,body{margin:0;padding:0;background:transparent;color-scheme:light}
body{display:flex;flex-direction:column;font:14px/1.4 system-ui,sans-serif}
body.is-loading{min-height:160px}
#nao-status{padding:10px 14px;color:#666;font-size:13px;text-align:center}
#nao-status.error{color:#b00020;background:rgba(176,0,32,.06);border-radius:6px;margin:8px}
#nao-status[hidden]{display:none}
#nao-frame{display:block;width:100%;height:640px;border:0;background:transparent}
#nao-frame[hidden]{display:none}
body.is-fullscreen{height:100vh}
body.is-fullscreen #nao-frame{flex:1 1 auto;min-height:0;height:auto !important}
</style>
</head>
<body>
<div id="nao-status" role="status">Starting…</div>
<iframe id="nao-frame" hidden allow="clipboard-write *; downloads *"></iframe>
<script src="${escapeHtmlAttr(mcpAppsUrl)}" onerror="try{console.warn('[nao-mcp-app] mcp-apps.js failed to load from ${escapeHtmlAttr(mcpAppsUrl)}')}catch(e){}"></script>
<script>
(function () {
	var statusEl = document.getElementById('nao-status');
	var frame = document.getElementById('nao-frame');
	var body = document.body;
	body.classList.add('is-loading');
	var embedResizeListener = null;
	var lastBlobUrl = null;
	var hostCapabilities = null;
	var chooseEmbedView = ${chooseEmbedView.toString()};
	// Hosts that block the embed URL (strict CSP) only ever render the inline blob delivered with the
	// tool result. That result is not replayed when the host re-mounts an earlier app iframe, so we
	// cache it per tool call and restore it instead of falling back to a stuck "Waiting for result…".
	var resultStorageKey = null;
	var lastResolvedPayload = null;

	function detachEmbedResizeListener() {
		if (embedResizeListener) {
			window.removeEventListener('message', embedResizeListener);
			embedResizeListener = null;
		}
	}

	function attachEmbedResizeListener() {
		detachEmbedResizeListener();
		embedResizeListener = function (event) {
			if (event.source !== frame.contentWindow) return;
			if (!event.data || event.data.type !== 'nao-embed-size') return;
			hideStatus();
			var h = event.data.height;
			if (typeof h !== 'number' || !isFinite(h) || h < 40 || h > 8000) return;
			// Extra slack beyond ceil(h): subpixel layout, iframe chrome, and host rounding
			// otherwise the iframe is a few px short and the inner document shows a tiny scroll.
			var next = Math.min(Math.ceil(h) + 32, 8000);
			var floorPx = 320;
			frame.style.height = Math.max(next, floorPx) + 'px';
		};
		window.addEventListener('message', embedResizeListener);
	}

	function setStatus(text, isError) {
		statusEl.textContent = text;
		statusEl.className = isError ? 'error' : '';
		statusEl.hidden = false;
		try { console.log('[nao-mcp-app]', isError ? 'ERROR' : 'INFO', text); } catch (e) {}
	}
	function applyHostContext(ctx) {
		if (!ctx || typeof ctx.displayMode !== 'string') return;
		body.classList.toggle('is-fullscreen', ctx.displayMode === 'fullscreen');
	}

	function hideStatus() {
		if (statusEl.className === 'error') return;
		statusEl.hidden = true;
		statusEl.textContent = '';
	}

	function setSrc(url) {
		if (!url || frame.src === url) return;
		detachEmbedResizeListener();
		var prevBlob = lastBlobUrl;
		lastBlobUrl = null;
		setStatus(url.indexOf('blob:') === 0 ? 'Loading preview…' : 'Loading…');
		attachEmbedResizeListener();
		frame.addEventListener('load', function () {
			body.classList.remove('is-loading');
			hideStatus();
			if (prevBlob && prevBlob !== url) {
				try {
					URL.revokeObjectURL(prevBlob);
				} catch (e) {}
			}
		}, { once: true });
		frame.src = url;
		if (url.indexOf('blob:') === 0) {
			lastBlobUrl = url;
		}
		frame.hidden = false;
	}

	// Custom stories only render inside nao: the tool reply already carries their link, so the app stays empty.
	function collapse() {
		detachEmbedResizeListener();
		frame.hidden = true;
		if (lastBlobUrl) {
			try {
				URL.revokeObjectURL(lastBlobUrl);
			} catch (e) {}
			lastBlobUrl = null;
		}
		frame.removeAttribute('src');
		body.classList.remove('is-loading');
		statusEl.hidden = true;
	}

	function setBlobHtml(html) {
		if (!html) return;
		var u;
		try {
			u = URL.createObjectURL(new Blob([html], { type: 'text/html;charset=utf-8' }));
		} catch (err) {
			setStatus('Preview could not be loaded.', true);
			return;
		}
		setSrc(u);
	}

	function parseJsonText(text) {
		try {
			return JSON.parse(text);
		} catch (e) {
			return null;
		}
	}

	function normalizeToolPayload(raw) {
		if (raw == null) return null;
		var p = raw;
		if (typeof p === 'string') {
			p = parseJsonText(p);
			if (!p) return null;
		}
		if (typeof p !== 'object' || Array.isArray(p)) return null;
		var sc = p.structuredContent;
		if (sc && typeof sc === 'object' && !Array.isArray(sc)) {
			p = sc;
		}
		var embedUrl =
			typeof p.embedUrl === 'string' ? p.embedUrl : typeof p.embed_url === 'string' ? p.embed_url : '';
		var chartBlob = typeof p.sandboxChartHtml === 'string' ? p.sandboxChartHtml : '';
		var storyBlob = typeof p.sandboxStoryHtml === 'string' ? p.sandboxStoryHtml : '';
		var mapBlob = typeof p.sandboxMapHtml === 'string' ? p.sandboxMapHtml : '';
		var sandboxBlob = chartBlob || storyBlob || mapBlob;
		var linkOnly = p.format === 'custom';
		if (!embedUrl && !sandboxBlob && !linkOnly) return null;
		return { embedUrl: embedUrl, sandboxChartHtml: sandboxBlob, linkOnly: linkOnly };
	}

	function payloadFromContentBlocks(content) {
		if (!Array.isArray(content)) return null;
		for (var i = 0; i < content.length; i++) {
			var block = content[i];
			if (block && block.type === 'text' && typeof block.text === 'string') {
				var parsed = parseJsonText(block.text);
				if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
					return normalizeToolPayload(parsed);
				}
			}
		}
		return null;
	}

	function mergeAppFields(primary, secondary) {
		if (!primary && !secondary) return null;
		if (!primary) return secondary;
		if (!secondary) return primary;
		var sandboxBlob =
			primary.sandboxChartHtml ||
			secondary.sandboxChartHtml ||
			primary.sandboxStoryHtml ||
			secondary.sandboxStoryHtml ||
			primary.sandboxMapHtml ||
			secondary.sandboxMapHtml ||
			'';
		return {
			embedUrl: primary.embedUrl || secondary.embedUrl || '',
			sandboxChartHtml: sandboxBlob,
			linkOnly: Boolean(primary.linkOnly || secondary.linkOnly),
		};
	}

	function resolveToolPayload(raw) {
		var fromContent = null;
		var envelope = null;
		if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
			if (Array.isArray(raw.content)) {
				fromContent = payloadFromContentBlocks(raw.content);
			}
			envelope = normalizeToolPayload(raw);
			if (raw.structuredContent) {
				envelope = mergeAppFields(envelope, normalizeToolPayload(raw.structuredContent));
			}
			if (raw.result != null) {
				envelope = mergeAppFields(envelope, resolveToolPayload(raw.result));
			}
			if (raw.params != null) {
				envelope = mergeAppFields(envelope, resolveToolPayload(raw.params));
			}
			if (raw.data != null) {
				envelope = mergeAppFields(envelope, resolveToolPayload(raw.data));
			}
		} else if (typeof raw === 'string') {
			envelope = normalizeToolPayload(raw);
		}
		return mergeAppFields(envelope, fromContent);
	}

	var hasRenderedPreview = false;

	function toolIdFromHostContext(ctx) {
		try {
			var id = ctx && ctx.toolInfo && ctx.toolInfo.id;
			if (typeof id === 'string' || typeof id === 'number') return String(id);
		} catch (e) {}
		return null;
	}

	function setResultStorageKeyFromContext(ctx) {
		var id = toolIdFromHostContext(ctx);
		resultStorageKey = id ? 'nao-mcp-embed:' + id : null;
		if (resultStorageKey && lastResolvedPayload) {
			writeStoredPayload(lastResolvedPayload);
		}
	}

	function writeStoredPayload(p) {
		if (!resultStorageKey || !p) return;
		try {
			sessionStorage.setItem(
				resultStorageKey,
				JSON.stringify({
					embedUrl: p.embedUrl || '',
					sandboxChartHtml: p.sandboxChartHtml || '',
					linkOnly: Boolean(p.linkOnly),
				}),
			);
		} catch (e) {}
	}

	function readStoredPayload() {
		if (!resultStorageKey) return null;
		try {
			var raw = sessionStorage.getItem(resultStorageKey);
			if (!raw) return null;
			var p = JSON.parse(raw);
			if (!p || typeof p !== 'object') return null;
			return {
				embedUrl: typeof p.embedUrl === 'string' ? p.embedUrl : '',
				sandboxChartHtml: typeof p.sandboxChartHtml === 'string' ? p.sandboxChartHtml : '',
				linkOnly: p.linkOnly === true,
			};
		} catch (e) {
			return null;
		}
	}

	function restoreRenderedPayload() {
		if (hasRenderedPreview) return true;
		var p = readStoredPayload();
		if (!p || (!p.embedUrl && !p.sandboxChartHtml && !p.linkOnly)) return false;
		renderPayload(p);
		return true;
	}

	function applyToolPayload(raw) {
		var p = resolveToolPayload(raw);
		if (!p) return false;
		lastResolvedPayload = p;
		writeStoredPayload(p);
		renderPayload(p);
		return true;
	}

	function renderPayload(p) {
		hasRenderedPreview = true;
		if (p.linkOnly) {
			collapse();
			return;
		}
		var view = chooseEmbedView(p.embedUrl, p.sandboxChartHtml.length > 0, hostCapabilities);
		if (view === 'frame') {
			setSrc(p.embedUrl);
		} else if (view === 'blob') {
			setBlobHtml(p.sandboxChartHtml);
		} else {
			setStatus('This client does not allow the nao preview. Open the link from the tool reply.', true);
		}
	}

	function ingestToolResult(raw) {
		if (applyToolPayload(raw)) {
			return true;
		}
		var errorText = extractErrorText(raw);
		if (errorText) {
			setStatus(errorText, true);
			hasRenderedPreview = true;
			return true;
		}
		return false;
	}

	function extractErrorText(raw) {
		if (!raw || typeof raw !== 'object') return '';
		if (raw.result && typeof raw.result === 'object' && !Array.isArray(raw.result)) {
			var fromResult = extractErrorText(raw.result);
			if (fromResult) return fromResult;
		}
		if (!raw.isError) return '';
		if (!Array.isArray(raw.content)) return '';
		var parts = [];
		for (var i = 0; i < raw.content.length; i++) {
			var block = raw.content[i];
			if (block && block.type === 'text' && typeof block.text === 'string') {
				parts.push(block.text);
			}
		}
		return parts.join('\\n').trim();
	}

	var mcpApp = null;
	var hostHandshakeDone = false;

	function markHostReady() {
		if (hostHandshakeDone) return;
		hostHandshakeDone = true;
		if (!hasRenderedPreview && !restoreRenderedPayload()) {
			setStatus('Waiting for result…');
		}
		try {
			console.log('[nao-mcp-app] host handshake ready');
		} catch (e) {}
	}

	function handleHostToolResult(params) {
		if (ingestToolResult(params)) {
			if (!hasErrorRendered()) {
				hideStatus();
			}
		}
	}

	function hasErrorRendered() {
		return statusEl && statusEl.className === 'error' && !statusEl.hidden;
	}

	function wireHostToolBridge() {
		window.addEventListener(
			'message',
			function (event) {
				var msg = event.data;
				if (!msg || typeof msg !== 'object') return;
				if (msg.jsonrpc === '2.0' && typeof msg.method === 'string') {
					if (msg.method === 'ui/notifications/tool-result') {
						handleHostToolResult(msg.params);
					} else if (msg.method === 'ui/notifications/host-context-changed') {
						applyHostContext(msg.params);
					} else if (msg.method === 'ui/notifications/tool-cancelled') {
						setStatus('Tool execution cancelled.', true);
					}
					return;
				}
				if (msg.type === 'tool-result' || msg.type === 'toolResult') {
					handleHostToolResult(msg.payload || msg.data || msg);
				}
			},
			{ passive: true },
		);
	}

	function runManualHostHandshake() {
		if (hostHandshakeDone) return;
		var initId = 1;
		var finished = false;
		function finish() {
			if (finished) return;
			finished = true;
			window.removeEventListener('message', onInitReply);
			try {
				window.parent.postMessage(
					{ jsonrpc: '2.0', method: 'ui/notifications/initialized', params: {} },
					'*',
				);
			} catch (e) {}
			markHostReady();
		}
		function onInitReply(event) {
			var msg = event.data;
			if (!msg || msg.jsonrpc !== '2.0') return;
			if (msg.id === initId && msg.result) {
				hostCapabilities = msg.result.hostCapabilities || null;
				applyHostContext(msg.result.hostContext);
				setResultStorageKeyFromContext(msg.result.hostContext);
				finish();
			}
		}
		window.addEventListener('message', onInitReply);
		setTimeout(finish, 5000);
		try {
			window.parent.postMessage(
				{
					jsonrpc: '2.0',
					id: initId,
					method: 'ui/initialize',
					params: {
						protocolVersion: '2026-01-26',
						appInfo: { name: 'nao-mcp-app', version: '0.1.0' },
						appCapabilities: { availableDisplayModes: ['inline', 'fullscreen'] },
					},
				},
				'*',
			);
		} catch (e) {
			finish();
		}
	}

	function connectToHost() {
		setStatus('Connecting…');
		if (typeof globalThis.App === 'function' && typeof globalThis.PostMessageTransport === 'function') {
			mcpApp = new globalThis.App(
				{ name: 'nao-mcp-app', version: '0.1.0' },
				{ availableDisplayModes: ['inline', 'fullscreen'] },
			);
			mcpApp.addEventListener('toolresult', handleHostToolResult);
			mcpApp.ontoolcancelled = function () {
				setStatus('Tool execution cancelled.', true);
			};
			mcpApp
				.connect(new globalThis.PostMessageTransport(window.parent, window.parent))
				.then(function () {
					try {
						hostCapabilities = mcpApp.getHostCapabilities() || null;
						applyHostContext(mcpApp.getHostContext());
						setResultStorageKeyFromContext(mcpApp.getHostContext());
					} catch (e) {}
					markHostReady();
				})
				.catch(function (err) {
					try {
						console.warn('[nao-mcp-app] App.connect failed; manual handshake', err);
					} catch (e2) {}
					runManualHostHandshake();
				});
			return;
		}
		try {
			console.warn('[nao-mcp-app] mcp-apps.js missing — manual ui/initialize handshake');
		} catch (e3) {}
		runManualHostHandshake();
	}

	wireHostToolBridge();
	connectToHost();

	function safeHttpUrl(url) {
		try {
			var parsed = new URL(url, window.location.href);
			if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
			return parsed.toString();
		} catch (e) {
			return null;
		}
	}

	function fallbackOpenInNewTab(url) {
		try {
			window.open(url, '_blank', 'noopener,noreferrer');
		} catch (e) {}
	}

	var openLinkViaHost = function (url) {
		if (!mcpApp || typeof mcpApp.openLink !== 'function') {
			fallbackOpenInNewTab(url);
			return;
		}
		mcpApp.openLink({ url: url })
			.then(function (res) {
				if (res && res.isError) {
					fallbackOpenInNewTab(url);
				}
			})
			.catch(function (err) {
				setStatus('Could not open link: ' + (err && err.message || err), true);
				fallbackOpenInNewTab(url);
			});
	};

	window.addEventListener('message', function (event) {
		var msg = event.data;
		if (!msg || typeof msg !== 'object') return;
		if (msg.type === 'nao-open-link' && typeof msg.url === 'string') {
			var safeUrl = safeHttpUrl(msg.url);
			if (!safeUrl) return;
			openLinkViaHost(safeUrl);
		}
	});
})();
</script>
</body>
</html>`;
}

export type EmbedView = 'frame' | 'blob' | 'none';

/**
 * Shows the real nao page only when the host lists its origin among the frame domains it allows, else the
 * self-contained blob. A host that reports no list gets the blob when there is one. Serialized into the
 * app shell, so it must not reference anything outside its own body.
 */
export function chooseEmbedView(
	embedUrl: string,
	hasBlob: boolean,
	hostCapabilities: McpUiHostCapabilities | null | undefined,
): EmbedView {
	const fallback = hasBlob ? 'blob' : 'none';
	if (!embedUrl) {
		return fallback;
	}
	const frameDomains = hostCapabilities?.sandbox?.csp?.frameDomains;
	if (!frameDomains) {
		return hasBlob ? 'blob' : 'frame';
	}
	const { protocol, host } = new URL(embedUrl);
	const isAllowed = frameDomains.some((domain) => {
		const normalized = domain.replace(/\/+$/, '');
		const wildcard = /^(https?:)\/\/\*\.(.+)$/.exec(normalized);
		if (wildcard) {
			return wildcard[1] === protocol && host.endsWith(`.${wildcard[2]}`);
		}
		return normalized === `${protocol}//${host}`;
	});
	return isAllowed ? 'frame' : fallback;
}

function escapeHtmlText(value: string): string {
	return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function escapeHtmlAttr(value: string): string {
	return escapeHtmlText(value).replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
