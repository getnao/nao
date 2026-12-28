import { Area, Bar, Funnel, Line, Pie, Radar, RadialBar, Scatter, Treemap } from 'recharts';

export * from 'recharts';

const ANIMATED_MARKS = [Area, Bar, Funnel, Line, Pie, Radar, RadialBar, Scatter, Treemap];

/** Recharts ignores this setting. Headless renders ask for it too: they capture a still, with no bar half grown. */
if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
	for (const mark of ANIMATED_MARKS) {
		Object.assign(mark.defaultProps, { isAnimationActive: false });
	}
}
