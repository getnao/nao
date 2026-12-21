import type { StoryTheme } from './story-theme';

/** No name and no logo shows nothing, a missing logo falls back to the name, and the name sits beside a logo only when both exist. */
export function normalizeBrandHeader(brand: StoryTheme['brand']): StoryTheme['brand'] {
	const hasName = brand.name.trim().length > 0;
	const hasLogo = Boolean(brand.logo);
	if (!hasName && !hasLogo) {
		return { ...brand, header: 'none', showName: false };
	}
	if (!hasLogo && (brand.header === 'logo' || brand.header === 'band')) {
		return { ...brand, header: 'name', showName: false };
	}
	if (!hasName && brand.header === 'name') {
		return { ...brand, header: 'logo', showName: false };
	}
	return { ...brand, showName: brand.showName && hasName && hasLogo && brand.header !== 'name' };
}

export function showsBrandIdentity(brand: StoryTheme['brand']): boolean {
	if (brand.header === 'none') {
		return false;
	}
	if (brand.header === 'name') {
		return Boolean(brand.name);
	}
	return Boolean(brand.logo || (brand.showName && brand.name));
}

export function StoryBrandMark({ brand }: { brand: StoryTheme['brand'] }) {
	const logo = brand.header === 'name' ? null : brand.logo;
	const showName = (brand.header === 'name' || brand.showName) && Boolean(brand.name);
	return (
		<span className='nao-brand-header__mark'>
			{logo && <img className='nao-brand-header__logo' src={logo} alt={showName ? '' : brand.name || 'Logo'} />}
			{showName && <span className='nao-brand-header__name'>{brand.name}</span>}
		</span>
	);
}
