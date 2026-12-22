import { createHash } from 'node:crypto';

import type { McpUiHostCapabilities } from '@modelcontextprotocol/ext-apps';
import { registerAppResource, RESOURCE_MIME_TYPE } from '@modelcontextprotocol/ext-apps/server';
import type { McpServer } from '@modelcontextprotocol/server';
import type { McpEmbedKind } from '@nao/shared/types';

import { env } from '../../env';
import { mcpAppsScriptUrl } from './mcp-apps-bundle';

export const STORY_APP_URI = 'ui://nao/app/story.html';
export const CHART_APP_URI = 'ui://nao/app/chart.html';
export const MAP_APP_URI = 'ui://nao/app/map.html';

/** The app-only tool the shell calls for the self-contained preview when the host will not frame the nao page. */
export const APP_PREVIEW_TOOL_NAME = 'get_app_preview';

/** The app-only tool the shell calls for a short signed-in link to the real nao story page. */
export const OPEN_APP_TOOL_NAME = 'open_nao_app';

const PREVIEW_ID_FIELD: Record<McpEmbedKind, string> = { story: 'id', chart: 'chartEmbedId', map: 'mapEmbedId' };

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
					text: buildAppShellHtml('Nao Story', 'story'),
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
					text: buildAppShellHtml('Nao Chart', 'chart'),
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
					text: buildAppShellHtml('Nao Map', 'map'),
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

function buildAppShellHtml(documentTitle: string, kind: McpEmbedKind): string {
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
body.is-fullscreen{height:100vh;overflow-y:auto}
body.is-fullscreen #nao-frame{flex:1 0 auto}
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
	var canFrameEmbed = ${canFrameEmbed.toString()};
	var APP_KIND = ${JSON.stringify(kind)};
	var APP_PREVIEW_TOOL = ${JSON.stringify(APP_PREVIEW_TOOL_NAME)};
	var OPEN_APP_TOOL = ${JSON.stringify(OPEN_APP_TOOL_NAME)};
	var NAO_APP_ORIGIN = ${JSON.stringify(new URL(env.BETTER_AUTH_URL).origin)};
	var PREVIEW_ID_FIELD = ${JSON.stringify(PREVIEW_ID_FIELD[kind])};
	var hostRequestCount = 0;
	var lastRenderedKey = null;
	var previewGeneration = 0;
	// The tool result is not replayed when the host re-mounts an earlier app iframe, so we cache what it
	// pointed at per tool call and restore it instead of falling back to a stuck "Waiting for result…".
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
		if (url.indexOf('blob:') !== 0) {
			frame.removeAttribute('sandbox');
		}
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
		// A preview can run code its story's author wrote, so it gets an opaque origin, away from this shell and its tools.
		frame.setAttribute('sandbox', 'allow-scripts');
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
		var linkOnly = p.format === 'custom' && !isPublishedCustomStory(p);
		var previewId = typeof p[PREVIEW_ID_FIELD] === 'string' ? p[PREVIEW_ID_FIELD] : '';
		var chatId = typeof p.chatId === 'string' ? p.chatId : typeof p.chat_id === 'string' ? p.chat_id : '';
		var previewHtml = typeof p.previewHtml === 'string' ? p.previewHtml : '';
		if (!embedUrl && !linkOnly && !previewId && !previewHtml) return null;
		return { embedUrl: embedUrl, linkOnly: linkOnly, previewId: previewId, chatId: chatId, previewHtml: previewHtml };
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
		return {
			embedUrl: primary.embedUrl || secondary.embedUrl || '',
			linkOnly: Boolean(primary.linkOnly || secondary.linkOnly),
			previewId: primary.previewId || secondary.previewId || '',
			chatId: primary.chatId || secondary.chatId || '',
			previewHtml: primary.previewHtml || secondary.previewHtml || '',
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
					linkOnly: Boolean(p.linkOnly),
					previewId: p.previewId || '',
					chatId: p.chatId || '',
					previewHtml: p.previewHtml || '',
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
				linkOnly: p.linkOnly === true,
				previewId: typeof p.previewId === 'string' ? p.previewId : '',
				chatId: typeof p.chatId === 'string' ? p.chatId : '',
				previewHtml: typeof p.previewHtml === 'string' ? p.previewHtml : '',
			};
		} catch (e) {
			return null;
		}
	}

	function restoreRenderedPayload() {
		if (hasRenderedPreview) return true;
		var p = readStoredPayload();
		if (!p || (!p.embedUrl && !p.linkOnly && !p.previewId && !p.previewHtml)) return false;
		renderPayload(p);
		return true;
	}

	function applyToolPayload(raw) {
		var p = resolveToolPayload(raw);
		if (!p) return false;
		if (
			lastResolvedPayload &&
			lastResolvedPayload.previewId &&
			lastResolvedPayload.previewId === p.previewId &&
			lastResolvedPayload.chatId === p.chatId &&
			lastResolvedPayload.previewHtml
		) {
			p.previewHtml = p.previewHtml || lastResolvedPayload.previewHtml;
		}
		lastResolvedPayload = p;
		writeStoredPayload(p);
		renderPayload(p);
		return true;
	}

	function isPublishedCustomStory(p) {
		return typeof p.version === 'number' && p.version > 0 && !(Array.isArray(p.buildErrors) && p.buildErrors.length > 0);
	}

	function renderPayload(p) {
		hasRenderedPreview = true;
		var renderKey = JSON.stringify([p.embedUrl, p.previewId, p.linkOnly, p.chatId]);
		if (renderKey === lastRenderedKey) return;
		lastRenderedKey = renderKey;
		previewGeneration++;
		if (canOpenNaoApp(p)) {
			openNaoApp(p);
			return;
		}
		renderWithoutSignIn(p);
	}

	function canOpenNaoApp(p) {
		return APP_KIND === 'story' && Boolean(p.previewId) && canFrameEmbed(NAO_APP_ORIGIN + '/', hostCapabilities);
	}

	function openNaoApp(p) {
		var generation = previewGeneration;
		setStatus('Opening nao…');
		callServerTool(OPEN_APP_TOOL, { storyId: p.previewId }).then(function (result) {
			if (generation !== previewGeneration) return;
			var url = result && !result.isError && result.structuredContent && result.structuredContent.url;
			if (typeof url === 'string' && canFrameEmbed(url, hostCapabilities)) {
				setSrc(url + hostFeatureFlags());
			} else {
				renderWithoutSignIn(p);
			}
		}, function () {
			if (generation !== previewGeneration) return;
			renderWithoutSignIn(p);
		});
	}

	function renderWithoutSignIn(p) {
		if (p.linkOnly) {
			collapse();
			return;
		}
		if (p.embedUrl && canFrameEmbed(p.embedUrl, hostCapabilities)) {
			setSrc(p.embedUrl);
		} else if (p.previewHtml) {
			setBlobHtml(p.previewHtml);
		} else {
			loadPreview(p.previewId, p.chatId);
		}
	}

	function loadPreview(previewId, chatId) {
		if (!previewId) {
			showPreviewUnavailable();
			return;
		}
		var generation = previewGeneration;
		setStatus('Loading preview…');
		var args = { kind: APP_KIND, id: previewId };
		if (chatId) args.chatId = chatId;
		callServerTool(APP_PREVIEW_TOOL, args).then(function (result) {
			if (generation !== previewGeneration) return;
			var html = result && !result.isError && result.structuredContent && result.structuredContent.html;
			if (typeof html === 'string' && html.length > 0) {
				if (
					lastResolvedPayload &&
					lastResolvedPayload.previewId === previewId &&
					lastResolvedPayload.chatId === (chatId || '')
				) {
					lastResolvedPayload.previewHtml = html;
					writeStoredPayload(lastResolvedPayload);
				}
				setBlobHtml(html);
			} else {
				showPreviewUnavailable();
			}
		}, function () {
			if (generation !== previewGeneration) return;
			showPreviewUnavailable();
		});
	}

	function applyHostCapabilities(caps) {
		var hadCapabilities = hostCapabilities != null;
		hostCapabilities = caps || null;
		if (!hadCapabilities && hostCapabilities && lastResolvedPayload) {
			lastRenderedKey = null;
			renderPayload(lastResolvedPayload);
		}
	}

	function showPreviewUnavailable() {
		setStatus('The nao preview could not be loaded. Open the link from the tool reply.', true);
	}

	function callServerTool(name, args) {
		if (mcpApp) {
			return mcpApp.callServerTool({ name: name, arguments: args });
		}
		return requestHost('tools/call', { name: name, arguments: args });
	}

	function hostFeatureFlags() {
		return (hostCapabilities.message ? '&ask=1' : '') + (hostCapabilities.downloadFile ? '&download=1' : '');
	}

	function downloadInHost(filename, mimeType, data) {
		var params = {
			contents: [
				{
					type: 'resource',
					resource: { uri: 'file:///' + filename.replace(/[\\\\/]/g, '_'), mimeType: mimeType, blob: data },
				},
			],
		};
		var request = mcpApp
			? mcpApp.downloadFile(params, { timeout: DOWNLOAD_TIMEOUT_MS })
			: requestHost('ui/download-file', params);
		request.then(
			function (result) {
				if (result && result.isError) {
					setStatus('The file was not saved: the download was refused or cancelled.', true);
				}
			},
			function (err) {
				setStatus('Could not download the file: ' + (err && err.message || err), true);
			},
		);
	}

	function askHost(text) {
		var params = { role: 'user', content: [{ type: 'text', text: text }] };
		var request = mcpApp ? mcpApp.sendMessage(params) : requestHost('ui/message', params);
		request.then(
			function (result) {
				if (result && result.isError) {
					setStatus('The conversation did not take the request. Wait a moment and send it again.', true);
				}
			},
			function (err) {
				setStatus('Could not send the request to the conversation: ' + (err && err.message || err), true);
			},
		);
	}

	// The host keeps only the last context update, so each one repeats the changes saved since the view opened.
	function tellHostStoryChanged(text) {
		if (!hostCapabilities || !hostCapabilities.updateModelContext) return;
		storyChanges = storyChanges
			.filter(function (change) {
				return change !== text;
			})
			.concat(text)
			.slice(-MAX_STORY_CHANGES);
		var params = { content: [{ type: 'text', text: storyChanges.join('\\n') }] };
		var request = mcpApp ? mcpApp.updateModelContext(params) : requestHost('ui/update-model-context', params);
		request.catch(function () {});
	}

	function requestHost(method, params) {
		return new Promise(function (resolve, reject) {
			var requestId = 'nao-shell-' + ++hostRequestCount;
			function onReply(event) {
				var msg = event.data;
				if (event.source !== window.parent || !msg || msg.jsonrpc !== '2.0' || msg.id !== requestId) return;
				window.removeEventListener('message', onReply);
				if (msg.error) {
					reject(msg.error);
				} else {
					resolve(msg.result);
				}
			}
			window.addEventListener('message', onReply);
			window.parent.postMessage({ jsonrpc: '2.0', id: requestId, method: method, params: params }, '*');
		});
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
		ingestToolResult(params);
	}

	function wireHostToolBridge() {
		window.addEventListener(
			'message',
			function (event) {
				if (event.source !== window.parent) return;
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
			if (event.source !== window.parent) return;
			var msg = event.data;
			if (!msg || msg.jsonrpc !== '2.0') return;
			if (msg.id === initId && msg.result) {
				onHostConnected(msg.result.hostCapabilities || null, msg.result.hostContext);
				finish();
				requestFullscreen(msg.result.hostContext);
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

	function onHostConnected(capabilities, context) {
		applyHostCapabilities(capabilities);
		applyHostContext(context);
		setResultStorageKeyFromContext(context);
	}

	function requestFullscreen(context) {
		if (!context || context.displayMode === 'fullscreen') return;
		var modes = context.availableDisplayModes;
		if (!Array.isArray(modes) || modes.indexOf('fullscreen') === -1) return;
		if (mcpApp && typeof mcpApp.requestDisplayMode === 'function') {
			mcpApp
				.requestDisplayMode({ mode: 'fullscreen' })
				.then(function (result) {
					applyHostContext({ displayMode: result && result.mode });
				})
				.catch(function () {});
			return;
		}
		try {
			window.parent.postMessage(
				{ jsonrpc: '2.0', id: 2, method: 'ui/request-display-mode', params: { mode: 'fullscreen' } },
				'*',
			);
		} catch (e) {}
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
						onHostConnected(mcpApp.getHostCapabilities() || null, mcpApp.getHostContext());
					} catch (e) {}
					markHostReady();
					requestFullscreen(mcpApp.getHostContext());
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

	var MAX_ASK_LENGTH = 8000;
	var MAX_STORY_CHANGE_LENGTH = 500;
	var MAX_STORY_CHANGES = 10;
	var storyChanges = [];
	var MAX_DOWNLOAD_BASE64_LENGTH = 40 * 1024 * 1024;
	var DOWNLOAD_TIMEOUT_MS = 10 * 60 * 1000;

	function isDownloadRequest(msg) {
		return (
			msg.type === 'nao-download-file' &&
			typeof msg.filename === 'string' &&
			msg.filename.length > 0 &&
			msg.filename.length <= 255 &&
			typeof msg.data === 'string' &&
			msg.data.length <= MAX_DOWNLOAD_BASE64_LENGTH &&
			(msg.mimeType === undefined || typeof msg.mimeType === 'string')
		);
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
		if (event.source !== frame.contentWindow) return;
		var msg = event.data;
		if (!msg || typeof msg !== 'object') return;
		if (msg.type === 'nao-open-link' && typeof msg.url === 'string') {
			var safeUrl = safeHttpUrl(msg.url);
			if (!safeUrl) return;
			openLinkViaHost(safeUrl);
		}
		// A preview runs its story author's code in an opaque origin, so only the signed-in nao page may speak as the user.
		if (event.origin !== NAO_APP_ORIGIN) return;
		if (msg.type === 'nao-ask-host' && typeof msg.text === 'string' && msg.text.length <= MAX_ASK_LENGTH) {
			askHost(msg.text);
		}
		if (
			msg.type === 'nao-story-changed' &&
			typeof msg.text === 'string' &&
			msg.text.length <= MAX_STORY_CHANGE_LENGTH
		) {
			tellHostStoryChanged(msg.text);
		}
		if (isDownloadRequest(msg)) {
			downloadInHost(msg.filename, msg.mimeType || 'application/octet-stream', msg.data);
		}
	});
})();
</script>
</body>
</html>`;
}

/**
 * Whether the host lists the nao origin among the frame domains it allows, so the shell can show the real nao
 * page instead of the self-contained preview. Serialized into the app shell, so it must not reference anything
 * outside its own body.
 */
export function canFrameEmbed(embedUrl: string, hostCapabilities: McpUiHostCapabilities | null | undefined): boolean {
	const frameDomains = hostCapabilities?.sandbox?.csp?.frameDomains;
	if (!frameDomains) {
		return false;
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
	return isAllowed;
}

function escapeHtmlText(value: string): string {
	return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function escapeHtmlAttr(value: string): string {
	return escapeHtmlText(value).replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
