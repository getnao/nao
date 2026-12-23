/** One look for every floating menu: dropdown, context menu and select. The `@` and `/` menus mirror it in styles.css. */
export const MENU_PANEL_CLASS =
	'[--muted-foreground:var(--menu-muted)] bg-popover text-popover-foreground rounded-xl border p-1 shadow-(--menu-shadow) overflow-x-hidden overflow-y-auto';

export const MENU_ITEM_CLASS =
	"relative flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-[13px] leading-5 font-normal text-popover-foreground outline-hidden cursor-pointer select-none focus:bg-(--menu-hover) data-disabled:pointer-events-none data-disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg]:stroke-[1.75] [&_svg:not([class*='size-'])]:size-4 [&_svg:not([class*='text-'])]:text-muted-foreground";

export const MENU_LABEL_CLASS = 'px-2 pt-2 pb-1 text-xs font-normal text-muted-foreground';

export const MENU_SEPARATOR_CLASS = 'mx-2 my-1 h-px bg-border/70';
