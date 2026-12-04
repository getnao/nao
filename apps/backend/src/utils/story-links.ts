export function storyPath(storyId: string): string {
	return `/stories/${storyId}`;
}

export function storyGuestPath(guestId: string): string {
	return `/shared-story/${guestId}`;
}
