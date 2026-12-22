import { downloadInHost } from '@/lib/mcp-app-host';
import { getMcpAppHost } from '@/lib/mcp-app-session';

export function triggerDownload(filename: string, blob: Blob): void {
	if (getMcpAppHost()?.canDownload) {
		void downloadInHost(filename, blob);
		return;
	}
	const url = URL.createObjectURL(blob);
	const link = document.createElement('a');
	link.href = url;
	link.download = filename;
	link.click();
	URL.revokeObjectURL(url);
}
