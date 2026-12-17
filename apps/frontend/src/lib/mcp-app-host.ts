/**
 * Asks the MCP app shell around this page to open `url` through the host, which shows it in a new tab. Answers false
 * when the page is not framed by a shell, so the caller can open the link itself.
 */
export function openLinkInHost(url: string): boolean {
	if (window.parent === window) {
		return false;
	}
	window.parent.postMessage({ type: 'nao-open-link', url }, '*');
	return true;
}

/** Sends `text` to the conversation around this page as a message from the user, through the MCP app shell. */
export function askHost(text: string) {
	window.parent.postMessage({ type: 'nao-ask-host', text }, '*');
}

/** Saves a file through the host, since the sandboxed frame of a conversation cannot download by itself. */
export async function downloadInHost(filename: string, blob: Blob) {
	const data = await blobToBase64(blob);
	window.parent.postMessage({ type: 'nao-download-file', filename, mimeType: blob.type, data }, '*');
}

async function blobToBase64(blob: Blob): Promise<string> {
	const dataUrl = await new Promise<string>((resolve, reject) => {
		const reader = new FileReader();
		reader.onload = () => resolve(String(reader.result));
		reader.onerror = () => reject(reader.error);
		reader.readAsDataURL(blob);
	});
	return dataUrl.slice(dataUrl.indexOf(',') + 1);
}
