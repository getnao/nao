import { useLayoutEffect, useState } from 'react';
import type { RefObject } from 'react';

/** Pixel heights of the shared table's header, rows and compact footer. */
const TABLE_HEADER_HEIGHT = 37;
const TABLE_ROW_HEIGHT = 29;
const TABLE_FOOTER_HEIGHT = 41;

/** The rows of a table filling its container: as many as fit, and the height that leaves no gap below them. */
export function useFittingRows(containerRef: RefObject<HTMLDivElement | null>, enabled: boolean) {
	const [height, setHeight] = useState(0);

	useLayoutEffect(() => {
		const container = containerRef.current;
		if (!enabled || !container) {
			return;
		}
		const measure = () => setHeight(container.clientHeight);
		measure();
		const observer = new ResizeObserver(measure);
		observer.observe(container);
		return () => observer.disconnect();
	}, [containerRef, enabled]);

	if (!enabled || height === 0) {
		return undefined;
	}
	const rowsHeight = height - TABLE_HEADER_HEIGHT - TABLE_FOOTER_HEIGHT;
	const pageSize = Math.max(1, Math.floor(rowsHeight / TABLE_ROW_HEIGHT));
	return { pageSize, rowHeight: Math.max(TABLE_ROW_HEIGHT, rowsHeight / pageSize) };
}
