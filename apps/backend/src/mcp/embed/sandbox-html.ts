import type { CustomBoundarySet } from '@nao/shared';

import { getActiveThemeForProject } from '../../services/custom-story';
import type { QueryDataMap } from '../../utils/story-download';
import { generateStoryHtml } from '../../utils/story-html';
import { backfillMissingQueryDataForSandbox } from '../../utils/story-query-data';
import { storyEmbedUrls } from '../urls';
import { SANDBOX_EMBED_ROOT_STYLES, SANDBOX_ICON_DOWNLOAD, SANDBOX_ICON_EXTERNAL_LINK } from './header';

type StorySandboxHeaderConfig = {
	kind: 'story';
	title: string;
	openUrl: string;
	pdfUrl: string;
	htmlUrl: string;
};

type ChartSandboxHeaderConfig = {
	kind: 'chart';
	title: string;
	naoChatUrl: string | null;
};

export async function buildStorySandboxHtml(params: {
	title: string;
	code: string;
	openInNaoUrl: string;
	storyId: string;
	projectId: string;
	chatId?: string | null;
	userId: string;
}): Promise<string> {
	const [queryData, theme] = await Promise.all([
		backfillMissingQueryDataForSandbox(params.code, {
			storyId: params.storyId,
			chatId: params.chatId,
			projectId: params.projectId,
			userId: params.userId,
		}),
		getActiveThemeForProject(params.projectId),
	]);
	const inner = wrapStoryBodyForMcpHeightMeasure(
		await generateStoryHtml(
			{ title: params.title, code: params.code },
			(queryData as QueryDataMap | null) ?? null,
			null,
			undefined,
			{ staticMaps: true, theme },
		),
	);
	const withEmbedStyle = injectMcpEmbedRootStyles(inner);

	const { pdfUrl, htmlUrl } = storyEmbedUrls(params.storyId, params.projectId, params.userId);
	const footerScript = buildSandboxEmbedFooterScript({
		kind: 'story',
		title: params.title,
		openUrl: params.openInNaoUrl,
		pdfUrl,
		htmlUrl,
	});

	return finalizeSandboxHtml(withEmbedStyle, footerScript);
}

export async function buildChartSandboxHtml(params: {
	title: string;
	chartBlock: string;
	queryId: string;
	columns: string[];
	data: Record<string, unknown>[];
	naoChatUrl: string | null;
}): Promise<string> {
	const code = `# ${params.title}\n\n${params.chartBlock}`;
	const queryData: QueryDataMap = {
		[params.queryId]: { columns: params.columns, data: params.data },
	};
	const inner = wrapStoryBodyForMcpHeightMeasure(await generateStoryHtml({ title: params.title, code }, queryData));
	const withEmbedStyle = injectMcpEmbedRootStyles(inner);

	const footerScript = buildSandboxEmbedFooterScript({
		kind: 'chart',
		title: params.title,
		naoChatUrl: params.naoChatUrl,
	});

	return finalizeSandboxHtml(withEmbedStyle, footerScript);
}

export async function buildMapSandboxHtml(params: {
	title: string;
	mapBlock: string;
	queryId: string;
	columns: string[];
	data: Record<string, unknown>[];
	naoChatUrl: string | null;
	customBoundaries?: CustomBoundarySet[];
}): Promise<string> {
	const code = `# ${params.title}\n\n${params.mapBlock}`;
	const queryData: QueryDataMap = {
		[params.queryId]: { columns: params.columns, data: params.data },
	};
	const inner = wrapStoryBodyForMcpHeightMeasure(
		await generateStoryHtml({ title: params.title, code }, queryData, null, params.customBoundaries, {
			staticMaps: true,
		}),
	);
	const withEmbedStyle = injectMcpEmbedRootStyles(inner);

	const footerScript = buildSandboxEmbedFooterScript({
		kind: 'chart',
		title: params.title,
		naoChatUrl: params.naoChatUrl,
	});

	return finalizeSandboxHtml(withEmbedStyle, footerScript);
}

function buildSandboxEmbedFooterScript(config: StorySandboxHeaderConfig | ChartSandboxHeaderConfig): string {
	const titleJs = escapeJsStringLiteral(config.title);
	const headerActionsJs =
		config.kind === 'story' ? buildStoryHeaderActionsJs(config) : buildChartHeaderActionsJs(config);

	return `
<script>
(function () {
	var headerTitle = ${titleJs};
	${headerActionsJs}
	function postOpenLink(url) {
		if (typeof parent !== 'undefined' && parent !== window) {
			parent.postMessage({ type: 'nao-open-link', url: url }, '*');
		}
	}
	function measureHeight() {
		var m = document.getElementById('nao-mcp-story-measure');
		if (m) {
			return Math.ceil(Math.max(80, m.scrollHeight, m.offsetHeight, m.getBoundingClientRect().height) + 6);
		}
		var e = document.documentElement;
		var b = document.body;
		return Math.ceil(Math.max(80, e.scrollHeight, b.scrollHeight) + 6);
	}
	function reportSize() {
		var h = measureHeight();
		if (typeof parent !== 'undefined' && parent !== window) {
			parent.postMessage({ type: 'nao-embed-size', height: Math.min(Math.max(h, 80), 8000) }, '*');
		}
	}
	function scheduleReports() {
		reportSize();
		requestAnimationFrame(function () {
			reportSize();
			requestAnimationFrame(reportSize);
		});
		[50, 150, 400, 900, 2000, 3500].forEach(function (ms) {
			setTimeout(reportSize, ms);
		});
	}
	function buildHeaderChrome() {
		var header = document.createElement('header');
		header.setAttribute('data-nao-mcp-app-header', '1');
		header.setAttribute('data-nao-mcp-story-chrome', '1');
		var h1 = document.createElement('h1');
		h1.textContent = headerTitle;
		var actions = document.createElement('div');
		actions.className = 'nao-mcp-header-actions';
		buildHeaderActions(actions);
		header.appendChild(h1);
		header.appendChild(actions);
		return header;
	}
	var chrome = buildHeaderChrome();
	var mRoot = document.getElementById('nao-mcp-story-measure');
	if (mRoot && mRoot.firstChild) {
		mRoot.insertBefore(chrome, mRoot.firstChild);
	} else if (mRoot) {
		mRoot.appendChild(chrome);
	} else {
		document.body.insertBefore(chrome, document.body.firstChild);
	}
	window.addEventListener('load', scheduleReports);
	window.addEventListener('resize', reportSize);
	if (typeof ResizeObserver !== 'undefined') {
		try {
			var mEl = document.getElementById('nao-mcp-story-measure');
			var ro = new ResizeObserver(reportSize);
			if (mEl) {
				ro.observe(mEl);
			} else {
				ro.observe(document.documentElement);
				ro.observe(document.body);
			}
		} catch (err) {}
	}
	if (document.fonts && document.fonts.ready) {
		document.fonts.ready.then(reportSize).catch(function () {});
	}
	reportSize();
})();
</script>
`;
}

function buildStoryHeaderActionsJs(config: StorySandboxHeaderConfig): string {
	const openUrl = escapeJsStringLiteral(config.openUrl);
	const pdfUrl = escapeJsStringLiteral(config.pdfUrl);
	const htmlUrl = escapeJsStringLiteral(config.htmlUrl);
	const downloadBtnHtml = escapeJsStringLiteral(
		`${SANDBOX_ICON_DOWNLOAD}<span class="nao-mcp-btn-text">Download</span>`,
	);
	const openBtnHtml = escapeJsStringLiteral(
		`${SANDBOX_ICON_EXTERNAL_LINK}<span class="nao-mcp-btn-text">Open in nao</span>`,
	);

	return `
	function buildHeaderActions(actions) {
		var openUrl = ${openUrl};
		var pdfUrl = ${pdfUrl};
		var htmlUrl = ${htmlUrl};
		var dlWrap = document.createElement('div');
		dlWrap.className = 'nao-mcp-dl-wrap';
		var dlBtn = document.createElement('button');
		dlBtn.type = 'button';
		dlBtn.className = 'nao-mcp-btn';
		dlBtn.innerHTML = ${downloadBtnHtml};
		dlBtn.setAttribute('aria-haspopup', 'true');
		var menu = document.createElement('div');
		menu.setAttribute('role', 'menu');
		menu.className = 'nao-mcp-menu';
		function addItem(label, url) {
			var mi = document.createElement('button');
			mi.type = 'button';
			mi.setAttribute('role', 'menuitem');
			mi.className = 'nao-mcp-menuitem';
			mi.textContent = label;
			mi.addEventListener('click', function (e) {
				e.preventDefault();
				e.stopPropagation();
				menu.style.display = 'none';
				postOpenLink(url);
			});
			menu.appendChild(mi);
		}
		addItem('PDF', pdfUrl);
		addItem('HTML', htmlUrl);
		dlBtn.addEventListener('click', function (e) {
			e.preventDefault();
			e.stopPropagation();
			menu.style.display = menu.style.display === 'none' ? 'block' : 'none';
		});
		document.addEventListener('click', function (ev) {
			if (!dlWrap.contains(ev.target)) {
				menu.style.display = 'none';
			}
		});
		dlWrap.appendChild(dlBtn);
		dlWrap.appendChild(menu);
		var openBtn = document.createElement('button');
		openBtn.type = 'button';
		openBtn.className = 'nao-mcp-btn';
		openBtn.setAttribute('title', 'Open in nao');
		openBtn.innerHTML = ${openBtnHtml};
		openBtn.addEventListener('click', function (e) {
			e.preventDefault();
			postOpenLink(openUrl);
		});
		actions.appendChild(dlWrap);
		actions.appendChild(openBtn);
	}`;
}

function buildChartHeaderActionsJs(config: ChartSandboxHeaderConfig): string {
	const naoChatUrlJs = config.naoChatUrl ? escapeJsStringLiteral(config.naoChatUrl) : 'null';
	const openBtnHtml = escapeJsStringLiteral(
		`${SANDBOX_ICON_EXTERNAL_LINK}<span class="nao-mcp-btn-text">Open in nao</span>`,
	);

	return `
	function buildHeaderActions(actions) {
		var naoChatUrl = ${naoChatUrlJs};
		if (!naoChatUrl) return;
		var openBtn = document.createElement('button');
		openBtn.type = 'button';
		openBtn.className = 'nao-mcp-btn';
		openBtn.setAttribute('title', 'Open in nao');
		openBtn.innerHTML = ${openBtnHtml};
		openBtn.addEventListener('click', function (e) {
			e.preventDefault();
			postOpenLink(naoChatUrl);
		});
		actions.appendChild(openBtn);
	}`;
}

function finalizeSandboxHtml(html: string, footerScript: string): string {
	return html.replace(/<\/body>\s*<\/html>\s*$/i, `${footerScript}</body></html>`);
}

/** Lets a self-contained preview tell the nao app shell its height, including custom stories that mount after load. */
export function withMcpPreviewHeightReporting(html: string): string {
	const withFooter = finalizeSandboxHtml(html, MCP_PREVIEW_HEIGHT_SCRIPT);
	return withFooter === html ? `${html}${MCP_PREVIEW_HEIGHT_SCRIPT}` : withFooter;
}

const MCP_PREVIEW_HEIGHT_SCRIPT = `
<script>
(function () {
	var lastSent = 0;
	try {
		var st = document.createElement('style');
		st.setAttribute('data-nao-mcp-preview-height', '1');
		st.textContent = '#root{min-height:0 !important}';
		(document.head || document.documentElement).appendChild(st);
	} catch (e0) {}
	function nodeBottom(el, vh) {
		if (!el || el.nodeType !== 1) return 0;
		var tag = el.tagName;
		if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'LINK') return 0;
		var h = Math.max(el.scrollHeight || 0, el.offsetHeight || 0);
		if (vh > 80 && Math.abs(h - vh) <= 1) {
			var nested = 0;
			var nestedKids = el.children;
			for (var n = 0; n < nestedKids.length; n++) {
				nested = Math.max(nested, nodeBottom(nestedKids[n], vh));
			}
			return nested;
		}
		if (h === 0) return 0;
		return el.getBoundingClientRect().top + (window.scrollY || 0) + h;
	}
	function measureHeight() {
		var source = document.getElementById('root') || document.body;
		if (!source) return 0;
		var vh = window.innerHeight || 0;
		var max = 0;
		var kids = source.children;
		for (var i = 0; i < kids.length; i++) {
			max = Math.max(max, nodeBottom(kids[i], vh));
		}
		if (max === 0) return 0;
		return Math.ceil(max + 6);
	}
	function reportSize() {
		var h = measureHeight();
		if (h < 80) return;
		h = Math.min(h, 8000);
		if (h === lastSent) return;
		lastSent = h;
		if (typeof parent !== 'undefined' && parent !== window) {
			parent.postMessage({ type: 'nao-embed-size', height: h }, '*');
		}
	}
	function scheduleReports() {
		reportSize();
		requestAnimationFrame(function () {
			reportSize();
			requestAnimationFrame(reportSize);
		});
		[50, 150, 400, 900, 2000, 3500].forEach(function (ms) {
			setTimeout(reportSize, ms);
		});
	}
	function watchContent() {
		var source = document.getElementById('root') || document.body;
		if (!source) return;
		if (typeof ResizeObserver !== 'undefined') {
			try {
				var ro = new ResizeObserver(reportSize);
				function observeKids() {
					var kids = source.children;
					for (var i = 0; i < kids.length; i++) {
						var el = kids[i];
						if (el.tagName === 'SCRIPT' || el.tagName === 'STYLE') continue;
						ro.observe(el);
					}
				}
				observeKids();
				if (typeof MutationObserver !== 'undefined') {
					new MutationObserver(function () {
						observeKids();
						reportSize();
					}).observe(source, { childList: true, subtree: true });
				}
			} catch (err) {}
		} else if (typeof MutationObserver !== 'undefined') {
			try {
				new MutationObserver(reportSize).observe(source, { childList: true, subtree: true });
			} catch (err2) {}
		}
	}
	window.addEventListener('load', scheduleReports);
	watchContent();
	if (document.fonts && document.fonts.ready) {
		document.fonts.ready.then(reportSize).catch(function () {});
	}
	reportSize();
})();
</script>
`;

function injectMcpEmbedRootStyles(html: string): string {
	return html.includes('</title>')
		? html.replace(/<\/title>/i, `</title>${SANDBOX_EMBED_ROOT_STYLES}`)
		: html.replace(/<head[^>]*>/i, (m) => `${m}${SANDBOX_EMBED_ROOT_STYLES}`);
}

function wrapStoryBodyForMcpHeightMeasure(html: string): string {
	const withOpen = html.replace(/<body(\s[^>]*)?>/i, '<body$1><div id="nao-mcp-story-measure">');
	return withOpen.replace(/<\/body>/i, '</div></body>');
}

function escapeJsStringLiteral(value: string): string {
	return JSON.stringify(value);
}
